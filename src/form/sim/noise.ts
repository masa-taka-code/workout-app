/**
 * 試験専用：姿勢推定のゆれ・失敗・外れ値・見えやすさ・world の誤差の模型。
 * すべて【設計値・暫定】（仕様 1.3 節）。MediaPipe の内部の平滑化の有無・パラメータは未確認の仮定なので、
 * 「平滑化なし／弱／強」を必ず振る。人ごとの関節中心の偏り（関節中心の定義の差）は「偏りに強いか」を見るためで、
 * 偏りの補正値をここで決めてはいけない（仕様 5.1 節）。
 *
 * 2D のゆれ：関節ごと・座標ごとの OU 過程（相関あり）＋白色ノイズ → 任意の平滑化（遅れを生む）。
 * 大きさ：関節ごとの倍率 × 奥側 ×2 × 速さの倍率（1 + k·相対速度）× lite ×1.5。
 * 分布外（mode B）：裾の重い t 分布（自由度 3）＋ 1/f 風の重ね合わせ、平滑化はアルファ・ベータ（一定速度）フィルタ。
 */
import type { GenMode, JointName, Joints3D, Smoothing } from './types'
import { JOINT_NAMES, LM_OF, otherSide } from './types'
import type { Landmark, Pose } from '../types'
import { chance, clamp, gauss, poisson, randInt, studentT3, uniform } from './random'
import type { Rng } from './random'

export interface NoiseCfg {
  mode: GenMode
  /** OU の定常 SD（画像の高さ比）・白色 SD・時定数（ミリ秒） */
  sigmaC: number
  sigmaW: number
  tauMs: number
  smoothing: Smoothing
  /** 速さの倍率の係数 k（0〜0.5） */
  speedK: number
  lite: boolean
  farMult: number
  visNear: number
  visFar: number
  /** コマごと検出失敗：割合と平均の長さ（コマ） */
  failRate: number
  failMeanLen: number
  /** 1 点の飛び：コマあたりの確率 */
  spikeRate: number
  /** 左右の取り違え・関節の飛びつきの回数の平均（セットあたり。φ の補正込み） */
  swapLambda: number
  driftLambda: number
  /** 隠れで「自信のある間違い」にする割合（0.2〜0.4） */
  confidentWrongP: number
  worldXY: number
  worldZ: number
  worldTauMs: number
  worldScale: number
  worldFault: 'none' | 'flat' | 'noisy' | 'flip'
  /** 人ごとの偏り（関節中心のずれ、m） */
  bias: { hipFwd: number; hipUp: number; kneeFwd: number; elbowFwd: number }
}

const JOINT_MULT: Record<string, number> = { nose: 0.8, shoulder: 1.2, elbow: 1.0, wrist: 1.5, hip: 1.3, knee: 1.0, ankle: 1.5, heel: 1.5, toe: 1.5 }
const kindOf = (j: JointName): string => (j === 'nose' ? 'nose' : j.slice(0, -1))

/** 関節中心の系統的な偏りを、推定側の 3D に入れる（真値は変えない） */
export function applyBias(J: Joints3D, b: NoiseCfg['bias']): Joints3D {
  const o = {} as Joints3D
  for (const j of JOINT_NAMES) o[j] = [J[j][0], J[j][1], J[j][2]]
  for (const t of ['L', 'R']) {
    const hip = o[`hip${t}` as JointName]
    hip[0] += b.hipFwd
    hip[1] += b.hipUp
    o[`knee${t}` as JointName][0] += b.kneeFwd
    o[`elbow${t}` as JointName][0] += b.elbowFwd
  }
  return o
}

/** 単位分散の OU 過程（時定数 tau ミリ秒、フレーム間隔 dtMs） */
function ouUnit(n: number, dtMs: number, tauMs: number, r: Rng, heavy: boolean): number[] {
  const rho = Math.exp(-dtMs / tauMs)
  const k = Math.sqrt(1 - rho * rho)
  const out: number[] = new Array(n)
  let x = gauss(r)
  for (let i = 0; i < n; i++) {
    out[i] = x
    x = rho * x + k * (heavy ? studentT3(r) : gauss(r))
  }
  return out
}

/** One Euro 風の平滑化（座標の単位は画像の高さ。速さは「高さの %／秒」で測る【設計値】） */
function oneEuro(xs: number[], tsMs: number[], minCut: number, beta: number): number[] {
  const out = [xs[0]]
  let dxh = 0
  const alpha = (dt: number, fc: number) => 1 / (1 + 1 / (2 * Math.PI * fc) / dt)
  for (let i = 1; i < xs.length; i++) {
    const dt = Math.max(1e-3, (tsMs[i] - tsMs[i - 1]) / 1000)
    const dx = (xs[i] - xs[i - 1]) / dt
    const ad = alpha(dt, 1)
    dxh = ad * dx + (1 - ad) * dxh
    const fc = minCut + beta * Math.abs(dxh) * 100
    const a = alpha(dt, fc)
    out.push(a * xs[i] + (1 - a) * out[i - 1])
  }
  return out
}

/** アルファ・ベータフィルタ（一定速度模型のカルマン風）。分布外の平滑化 */
function alphaBeta(xs: number[], tsMs: number[]): number[] {
  const out = [xs[0]]
  let v = 0
  const a = 0.5
  const bt = 0.15
  for (let i = 1; i < xs.length; i++) {
    const dt = Math.max(1e-3, (tsMs[i] - tsMs[i - 1]) / 1000)
    const pred = out[i - 1] + v * dt
    const res = xs[i] - pred
    out.push(pred + a * res)
    v += (bt * res) / dt
  }
  return out
}

function smoothSeries(xs: number[], ts: number[], kind: Smoothing): number[] {
  if (kind === 'none') return xs
  if (kind === 'weak') return oneEuro(xs, ts, 3, 0.01)
  if (kind === 'strong') return oneEuro(xs, ts, 1, 0.005)
  return alphaBeta(xs, ts)
}

export interface RenderIn {
  n: number
  /** 公称のフレーム時刻（ミリ秒） */
  times: number[]
  aspect: number
  /** [関節][コマ]：偏りを入れた推定側の投影（画像の高さ＝1、中心が 0）と、カメラの奥行き */
  xh: number[][]
  yh: number[][]
  Z: number[][]
  /** [関節][コマ]：真の world（メートル、股関節の中点が原点、x 右・y 下・z 奥） */
  wx: number[][]
  wy: number[][]
  wz: number[][]
  /** [関節][コマ]：隠れの割合 */
  occ: number[][]
  /** [関節][コマ]：相対速度（体節長／秒） */
  speed: number[][]
  nearTag: 'L' | 'R'
  /** 飛び・取り違えの対象にする関節（主関節の側）と、取り違えの組 */
  relevant: JointName[]
  swapGroups: JointName[][]
  driftJoints: JointName[]
}

export interface RenderOut {
  pose: (Pose | undefined)[]
  world: (Pose | undefined)[]
  /** 入れた事象の記録（検証・集計用） */
  events: { spikes: number; swaps: number; drifts: number; failFrames: number; confidentWrong: number }
}

const blankLm = (): Landmark => ({ x: 0.5, y: 0.5, z: 0, visibility: 0 })

export function renderPoses(inp: RenderIn, cfg: NoiseCfg, r: Rng): RenderOut {
  const { n, times } = inp
  const dtMs = n > 1 ? (times[n - 1] - times[0]) / (n - 1) : 33
  const heavy = cfg.mode === 'B'
  const J = JOINT_NAMES.length
  const nearIdx = (j: JointName) => (j !== 'nose' && !j.endsWith(inp.nearTag) ? false : true)

  // 1. 2D のゆれ：関節・座標ごとの OU ＋ 白色
  const px: number[][] = []
  const py: number[][] = []
  JOINT_NAMES.forEach((jn, j) => {
    const mult = JOINT_MULT[kindOf(jn)] * (nearIdx(jn) ? 1 : cfg.farMult) * (cfg.lite ? 1.5 : 1)
    const make = (base: number[]) => {
      // 分布外：裾の重い OU ＋ 時定数の長い OU（1/f 風）の重ね合わせ。分散はおよそ 1 にそろえる
      const ou = ouUnit(n, dtMs, cfg.tauMs, r, heavy)
      const slow = heavy ? ouUnit(n, dtMs, cfg.tauMs * 8, r, false) : null
      const out: number[] = new Array(n)
      for (let i = 0; i < n; i++) {
        const sp = 1 + cfg.speedK * inp.speed[j][i]
        const m = mult * sp
        const white = cfg.sigmaW * (heavy ? studentT3(r) : gauss(r))
        out[i] = base[i] + m * (cfg.sigmaC * (slow ? 0.7 * ou[i] + 0.7 * slow[i] : ou[i]) + white)
      }
      return smoothSeries(out, times, cfg.smoothing)
    }
    px.push(make(inp.xh[j]))
    py.push(make(inp.yh[j]))
  })

  // 2. visibility：セットごとの基準 ＋ OU（時定数 0.5 秒、SD 0.03）
  const vis: number[][] = JOINT_NAMES.map(jn => {
    const base = nearIdx(jn) ? cfg.visNear : cfg.visFar
    const ou = ouUnit(n, dtMs, 500, r, false)
    return ou.map(v => clamp(base + 0.03 * v, 0, 1))
  })

  // 3. 隠れ：隠れの区間ごとに「自信のある間違い」か決める。普通は visibility を下げて位置を乱す
  let confidentWrong = 0
  const pos = { x: px, y: py }
  const confidentMask: boolean[][] = JOINT_NAMES.map(() => new Array(n).fill(false))
  JOINT_NAMES.forEach((jn, j) => {
    let i = 0
    while (i < n) {
      if (inp.occ[j][i] <= 0.3) { i++; continue }
      let e = i
      while (e < n && inp.occ[j][e] > 0.3) e++
      const cw = jn !== 'nose' && chance(r, cfg.confidentWrongP)
      if (cw) confidentWrong++
      for (let k = i; k < e; k++) {
        const o = inp.occ[j][k]
        if (cw) {
          confidentMask[j][k] = true
          vis[j][k] = clamp(vis[j][k] * (1 - 0.1 * o), 0.6, 0.9)
        } else {
          vis[j][k] = vis[j][k] * (1 - 0.8 * o)
          pos.x[j][k] += 0.012 * o * gauss(r)
          pos.y[j][k] += 0.012 * o * gauss(r)
        }
      }
      i = e
    }
  })
  // 自信のある間違い：反対側の同じ関節へ寄る（隠れの割合 × 0.9）。寄せ先は寄せる前の位置を使う
  const x0 = pos.x.map(a => a.slice())
  const y0 = pos.y.map(a => a.slice())
  JOINT_NAMES.forEach((jn, j) => {
    const jo = JOINT_NAMES.indexOf(otherSide(jn))
    for (let i = 0; i < n; i++) {
      if (!confidentMask[j][i] || jo === j) continue
      const w = 0.9 * inp.occ[j][i]
      pos.x[j][i] = x0[j][i] * (1 - w) + x0[jo][i] * w
      pos.y[j][i] = y0[j][i] * (1 - w) + y0[jo][i] * w
    }
  })

  // 4. 外れ値：1 点の飛び・左右の取り違え・関節の飛びつき
  let spikes = 0
  let swaps = 0
  let drifts = 0
  const idxOf = (j: JointName) => JOINT_NAMES.indexOf(j)
  if (cfg.spikeRate > 0 && inp.relevant.length > 0) {
    for (let i = 0; i < n; i++) {
      if (!chance(r, cfg.spikeRate)) continue
      const j = idxOf(inp.relevant[Math.floor(r() * inp.relevant.length)])
      const amp = uniform(r, 0.1, 0.3)
      const ang = r() * 2 * Math.PI
      pos.x[j][i] += amp * Math.cos(ang)
      pos.y[j][i] += amp * Math.sin(ang)
      spikes++
    }
  }
  const nSwap = poisson(r, cfg.swapLambda)
  for (let s = 0; s < nSwap && inp.swapGroups.length > 0; s++) {
    const grp = inp.swapGroups[Math.floor(r() * inp.swapGroups.length)]
    const len = randInt(r, 1, 10)
    const a = randInt(r, 0, Math.max(0, n - 1 - len))
    for (let i = a; i < Math.min(n, a + len); i++) {
      for (const jn of grp) {
        const j = idxOf(jn)
        const jo = idxOf(otherSide(jn))
        for (const arr of [pos.x, pos.y, vis]) {
          const t = arr[j][i]
          arr[j][i] = arr[jo][i]
          arr[jo][i] = t
        }
      }
    }
    swaps++
  }
  const nDrift = poisson(r, cfg.driftLambda)
  for (let s = 0; s < nDrift && inp.driftJoints.length > 0; s++) {
    const jn = inp.driftJoints[Math.floor(r() * inp.driftJoints.length)]
    const j = idxOf(jn)
    const jo = idxOf(otherSide(jn))
    const len = randInt(r, 3, 15)
    const a = randInt(r, 0, Math.max(0, n - 1 - len))
    const peak = uniform(r, 0.6, 1.0)
    for (let k = 0; k < len; k++) {
      const i = a + k
      if (i >= n) break
      const w = peak * Math.sin((Math.PI * (k + 0.5)) / len)
      pos.x[j][i] = pos.x[j][i] * (1 - w) + x0[jo][i] * w
      pos.y[j][i] = pos.y[j][i] * (1 - w) + y0[jo][i] * w
    }
    drifts++
  }

  // 5. world：OU の誤差（xy・z）＋ 尺度 ＋ 崩れ
  const wTau = cfg.worldTauMs
  const sigZ = cfg.worldFault === 'noisy' ? 0.3 : cfg.worldZ
  const wxN: number[][] = []
  const wyN: number[][] = []
  const wzN: number[][] = []
  // 同じ肢（腕・脚）の関節は誤差の大部分を共有する（骨の長さの誤差が独立ノイズほど大きくならない）。分散の 80% が共通、20% が関節ごと【設計値】
  const groupOf = (jn: JointName): string => (jn === 'nose' ? 'nose' : `${/^(shoulder|elbow|wrist)/.test(jn) ? 'arm' : 'leg'}${jn.slice(-1)}`)
  const common = new Map<string, number[][]>()
  const commonOf = (g: string) => {
    let c = common.get(g)
    if (!c) {
      c = [ouUnit(n, dtMs, wTau, r, heavy), ouUnit(n, dtMs, wTau, r, heavy), ouUnit(n, dtMs, wTau, r, heavy)]
      common.set(g, c)
    }
    return c
  }
  const SC = Math.sqrt(0.8)
  const SI = Math.sqrt(0.2)
  JOINT_NAMES.forEach((jn, j) => {
    const cm = commonOf(groupOf(jn))
    const ox = ouUnit(n, dtMs, wTau, r, heavy)
    const oy = ouUnit(n, dtMs, wTau, r, heavy)
    const oz = ouUnit(n, dtMs, wTau, r, heavy)
    wxN.push(ox.map((v, i) => cfg.worldScale * inp.wx[j][i] + cfg.worldXY * (SC * cm[0][i] + SI * v)))
    wyN.push(oy.map((v, i) => cfg.worldScale * inp.wy[j][i] + cfg.worldXY * (SC * cm[1][i] + SI * v)))
    wzN.push(oz.map((v, i) => {
      if (cfg.worldFault === 'flat') return 0
      const z = cfg.worldScale * inp.wz[j][i] + sigZ * (SC * cm[2][i] + SI * v)
      return cfg.worldFault === 'flip' ? -z : z
    }))
  })

  // 6. コマごとの検出失敗（幾何分布の長さのかたまり）
  const failed: boolean[] = new Array(n).fill(false)
  let failFrames = 0
  if (cfg.failRate > 0) {
    const start = cfg.failRate / ((1 - cfg.failRate) * cfg.failMeanLen)
    let i = 0
    while (i < n) {
      if (chance(r, start)) {
        const len = Math.max(1, Math.round(-Math.log(Math.max(r(), 1e-9)) * cfg.failMeanLen))
        for (let k = 0; k < len && i + k < n; k++) { failed[i + k] = true; failFrames++ }
        i += len
      } else i++
    }
  }

  // 7. 姿勢を組み立てる（画面外は visibility を下げて枠の内側にはりつける）
  const pose: (Pose | undefined)[] = []
  const world: (Pose | undefined)[] = []
  for (let i = 0; i < n; i++) {
    if (failed[i]) { pose.push(undefined); world.push(undefined); continue }
    const p: Pose = Array.from({ length: 33 }, blankLm)
    const w: Pose = Array.from({ length: 33 }, blankLm)
    for (let j = 0; j < J; j++) {
      const lm = LM_OF[JOINT_NAMES[j]]
      let x = 0.5 + pos.x[j][i] / inp.aspect
      let y = 0.5 + pos.y[j][i]
      let v = clamp(vis[j][i], 0, 1)
      if (x < 0 || x > 1 || y < 0 || y > 1) {
        v = uniform(r, 0.05, 0.3)
        x = clamp(x, 0, 1)
        y = clamp(y, 0, 1)
        if (x === 0 || x === 1) x = x === 0 ? uniform(r, 0, 0.03) : uniform(r, 0.97, 1)
        if (y === 0 || y === 1) y = y === 0 ? uniform(r, 0, 0.03) : uniform(r, 0.97, 1)
      }
      p[lm] = { x, y, z: wzN[j][i], visibility: v }
      w[lm] = { x: wxN[j][i], y: wyN[j][i], z: wzN[j][i], visibility: v }
    }
    pose.push(p)
    world.push(w)
  }
  return { pose, world, events: { spikes, swaps, drifts, failFrames, confidentWrong } }
}

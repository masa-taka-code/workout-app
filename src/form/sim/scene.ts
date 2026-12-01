/**
 * 試験専用：作り物の姿勢データの生成器 v2（9 種目）。アプリのコードからは import しない。
 * 既存の synthetic.ts（3 種目・真横中心）は変えずに残し、こちらは別ファイルで作る。
 *
 * 流れ：体格・柔軟性 → テンポ・疲労 → 崩れの計画 → 運動模型（3D） → カメラ（投影・手持ち）→ 隠れ →
 *       ノイズ（OU＋白色＋平滑化・失敗・外れ値・world の誤差）→ コマ落ち・時刻のゆらぎ。
 * 真値は「3D の角度」と「ノイズなしの 2D 投影の角度」の 2 つ。崩れのラベルは 3D の真値から決める。
 *
 * 乱数：seed = hash32(名前空間, 生成器のバージョン, 種目, セル番号, セット番号)。セットの中は
 * body・tempo・camera・noise・occ・faults の流れを別々にし、因子は「いったん全部引いてから上書き」する
 * （ある因子を変えても、ほかの因子の乱数が変わらない）。数値はすべて【設計値・暫定】。
 */
import { CONFIG, isLegKey } from '../rules'
import { jointAngle } from '../geometry'
import type { Pt } from '../geometry'
import { FRAME_MARGIN, LEG_DIST_EXTREME, LEG_DIST_MAX, LEG_DIST_MIN, ARM_DIST_EXTREME, ARM_DIST_MIN } from '../placement'
import { viewOkFromPhi } from '../measure'
import { tiltLevel } from '../tilt'
import type { Pose } from '../types'
import { makeBody } from './body'
import type { BodyV2 } from './body'
import { makeCamera } from './camera'
import type { CameraSpec, Projected } from './camera'
import { applyFaults, faultDefsFor, levelOf, planFaults } from './faults'
import type { FaultLevel } from './faults'
import { barCenter, benchBox, drawStyle, jointsAt, mainAngle, mainTag, trunkLean3D, valgus3D } from './kinematics'
import { applyBias, renderPoses } from './noise'
import type { NoiseCfg } from './noise'
import { occlusionAt } from './occlusion'
import type { OcclusionCfg } from './occlusion'
import { chance, clamp, gauss, hash32, pick, randInt, stream, uniform } from './random'
import { drawTempo, eccentricFirst, makeProgress } from './tempo'
import { JOINT_NAMES } from './types'
import type { Ex, GenMode, JointName, Joints3D, RepParams, SideLabel, Smoothing } from './types'
import { RAD } from './vec'

/** 生成器のバージョン。模型・分布を変えたら必ず変える（変えたら、調整前後の比較はやり直し） */
export const GENERATOR_VERSION = 'g2'

export interface SeedParts {
  ns: string
  ex: Ex
  cell: number
  set: number
}

export function seedOf(p: SeedParts, version = GENERATOR_VERSION): number {
  return hash32(p.ns, version, p.ex, p.cell, p.set)
}

/** 名前空間 → 生成器のモード（ood は模型の形を変えた生成器 B） */
export function modeOfNamespace(ns: string): GenMode {
  return ns.startsWith('ood') ? 'B' : 'A'
}

/** セットごとに決まる因子（すべて数値・列挙。記録して後で層別する） */
export interface Factors {
  phiDev: number
  nearSide: SideLabel
  mirrored: boolean
  camHeight: number
  camDist: number
  roll: number
  pitchExtra: number
  vfov: number
  aspect: number
  fps: number
  dropRate: number
  jitterMs: number
  handheldDeg: number
  tiltErr: number
  tiltAvailable: boolean
  sigmaC: number
  sigmaW: number
  tauMs: number
  smoothing: Smoothing
  speedK: number
  lite: boolean
  visNear: number
  visFar: number
  failRate: number
  failMeanLen: number
  spikeRate: number
  swapBase: number
  driftLambda: number
  confidentWrongP: number
  worldXY: number
  worldZ: number
  worldTauMs: number
  worldScale: number
  worldFault: 'none' | 'flat' | 'noisy' | 'flip'
  occlusion: boolean
  limbR: number
  plateDia: number
  posts: number
  nReps: number
  hipFwd: number
  hipUp: number
  kneeFwd: number
  elbowFwd: number
}

export type FactorOverrides = Partial<Factors>

export interface SceneSpec {
  ex: Ex
  seed: SeedParts
  overrides?: FactorOverrides
  /** 崩れを入れない（テスト用） */
  noFaults?: boolean
}

export interface SceneFrameV2 {
  /** ミリ秒（0 始まり、時刻のゆらぎを含む） */
  t: number
  pose: Pose | undefined
  world: Pose | undefined
  /** スマホの傾きセンサーの値（画像上の向き、度）。使えなければ undefined */
  tiltDeg: number | undefined
}

export interface TruthFault {
  value: number
  level: FaultLevel
  injected: boolean
}

export interface TruthRepV2 {
  index: number
  /** すべて秒 */
  startA: number
  endA: number
  startB: number
  endB: number
  bottomT: number
  eccA: number
  conA: number
  eccB: number
  conB: number
  /** 主関節の最小の内角（3D／ノイズなしの 2D 投影） */
  angle3d: number
  angle2d: number
  /** 主関節の最大の内角（3D） */
  top3d: number
  faults: Record<string, TruthFault>
}

export interface PlacementTruth {
  level: 'ok' | 'caution' | 'ng'
  reasons: string[]
}

export interface SceneV2 {
  version: string
  ex: Ex
  mode: GenMode
  seed: number
  frames: SceneFrameV2[]
  aspect: number
  fps: number
  nearSide: SideLabel
  /** 主関節を測る側（bss は前脚の側） */
  mainSide: SideLabel
  /** 最初の下ろしが始まる時刻（秒）。待機中の立位はこの手前 */
  leadS: number
  truth: {
    reps: TruthRepV2[]
    placement: PlacementTruth
    /** 真横（lateral は正面）基準でなく、アプリの定義の φ（0＝真横、90＝正面） */
    phiTrue: number
    worldOk: boolean
    /** g2：安全に関わる崩れを強制で入れたセットか */
    boosted: boolean
  }
  factors: Factors
  strata: {
    phiBand: string
    noiseBand: string
    occluded: boolean
    swapped: boolean
    heightBand: string
  }
  events: { spikes: number; swaps: number; drifts: number; failFrames: number; confidentWrong: number; droppedFrames: number }
  body: BodyV2
}

/** yaw（度）→ アプリの φ（0〜90） */
export function foldYaw(yawDeg: number): number {
  const y = (((yawDeg % 180) + 180) % 180)
  return y > 90 ? 180 - y : y
}

const EXTENT_SCALE: Record<Ex, number> = {
  squat: 1, bench: 0.85, curl: 1, rdl: 1, ohp: 1.15, lateral: 1.1, pulldown: 1.1, ohext: 1.15, bss: 1,
}
const BARBELL: Ex[] = ['squat', 'bench', 'rdl', 'ohp']

/** 因子を引く（全部引いてから上書き）。順序と引く回数は固定 */
export function drawFactors(ex: Ex, mode: GenMode, rCam: ReturnType<typeof stream>, rNoise: ReturnType<typeof stream>, rOcc: ReturnType<typeof stream>, rTempo: ReturnType<typeof stream>, body: BodyV2): Factors {
  const A = mode === 'A'
  const phiMag = A ? uniform(rCam, 0, 45) : uniform(rCam, 45, 55)
  const phiSign = rCam() < 0.5 ? -1 : 1
  const nearSide: SideLabel = chance(rCam, 0.5) ? 'left' : 'right'
  const mirrored = chance(rCam, 0.5)
  const camHeight = uniform(rCam, 0.3, 1.5)
  const camDist = uniform(rCam, 1.5, 4.0) * EXTENT_SCALE[ex] * (body.H / 1.75)
  const roll = uniform(rCam, -8, 8)
  const pitchExtra = uniform(rCam, -5, 5)
  const vfov = uniform(rCam, 55, 75)
  const ar = rCam()
  const aspect = A ? (ar < 0.45 ? 3 / 4 : ar < 0.85 ? 9 / 16 : 16 / 9) : 1
  const fr = rCam()
  const fps = A ? (fr < 0.15 ? 24 : fr < 0.65 ? 30 : 60) : 24
  const dropRate = A ? uniform(rCam, 0, 0.1) : 0.15
  const jitterMs = uniform(rCam, 0, 3)
  const hand = rCam()
  const handheldDeg = hand < 0.7 ? 0 : uniform(rCam, 0.5, 3)
  const tiltErr = uniform(rCam, -1.5, 1.5)
  const tiltAvailable = rCam() >= 0.2

  const sigmaC = uniform(rNoise, 0.002, 0.006)
  const sigmaW = uniform(rNoise, 0.0005, 0.002)
  const tauMs = uniform(rNoise, 60, 300)
  const sm = rNoise()
  const smoothing: Smoothing = A ? (sm < 0.25 ? 'none' : sm < 0.7 ? 'weak' : 'strong') : 'kalman'
  const speedK = uniform(rNoise, 0, 0.5)
  const lite = chance(rNoise, 0.25)
  const visNear = uniform(rNoise, 0.85, 0.99)
  const visFar = uniform(rNoise, 0.5, 0.85)
  const failRate = uniform(rNoise, 0, A ? 0.1 : 0.2)
  const failMeanLen = uniform(rNoise, 3, 15)
  const spikeRate = uniform(rNoise, 0, 0.03)
  const swapBase = uniform(rNoise, 0, 3) * (A ? 1 : 3)
  const driftLambda = uniform(rNoise, 0, 1.5)
  const confidentWrongP = uniform(rNoise, 0.2, 0.4)
  const worldXY = uniform(rNoise, 0.01, 0.03)
  const worldZ = uniform(rNoise, 0.03, 0.08)
  const worldTauMs = uniform(rNoise, 200, 500) * (A ? 1 : 4)
  const worldScale = A ? uniform(rNoise, 0.9, 1.1) : uniform(rNoise, 0.8, 1.2)
  const wf = rNoise()
  const worldFault = wf < 0.05 ? 'flat' : wf < 0.1 ? 'noisy' : wf < 0.15 ? 'flip' : 'none'
  const hipFwd = uniform(rNoise, -0.02, 0.04)
  const hipUp = uniform(rNoise, 0, 0.03)
  const kneeFwd = uniform(rNoise, -0.015, 0.015)
  const elbowFwd = uniform(rNoise, -0.015, 0.015)

  const occlusion = chance(rOcc, 0.7)
  const limbR = uniform(rOcc, 0.05, 0.08)
  const plateDia = BARBELL.includes(ex) && chance(rOcc, 0.8) ? (A ? pick(rOcc, [0.45, 0.3]) : 0.5) : 0
  const posts = randInt(rOcc, 0, 2)
  const nReps = randInt(rTempo, 6, 10)
  return {
    phiDev: phiSign * phiMag, nearSide, mirrored, camHeight, camDist, roll, pitchExtra, vfov, aspect, fps, dropRate, jitterMs,
    handheldDeg, tiltErr, tiltAvailable, sigmaC, sigmaW, tauMs, smoothing, speedK, lite, visNear, visFar, failRate, failMeanLen,
    spikeRate, swapBase, driftLambda, confidentWrongP, worldXY, worldZ, worldTauMs, worldScale, worldFault,
    occlusion, limbR, plateDia, posts, nReps, hipFwd, hipUp, kneeFwd, elbowFwd,
  }
}

/** 主関節の 2D の角度（アプリと同じ式。座標は画像の高さ＝1 の単位） */
function angle2D(ex: Ex, P: Record<JointName, Projected>, tag: 'L' | 'R'): number {
  const pt = (n: string): Pt => {
    const q = P[`${n}${tag}` as JointName]
    return { x: q.xh, y: q.yh }
  }
  switch (ex) {
    case 'squat': case 'bss': return jointAngle(pt('hip'), pt('knee'), pt('ankle'))
    case 'rdl': return jointAngle(pt('shoulder'), pt('hip'), pt('knee'))
    case 'lateral': {
      const ab = (t: 'L' | 'R') => {
        const p = (n: string): Pt => {
          const q = P[`${n}${t}` as JointName]
          return { x: q.xh, y: q.yh }
        }
        return jointAngle(p('hip'), p('shoulder'), p('elbow'))
      }
      return 180 - Math.max(ab('L'), ab('R'))
    }
    default: return jointAngle(pt('shoulder'), pt('elbow'), pt('wrist'))
  }
}

interface RepAgg {
  minMain: number
  maxMain: number
  min2d: number
  maxLean: number
  valgusMax: number
  kneeAtMin: number
}

export function makeSceneV2(spec: SceneSpec): SceneV2 {
  const { ex } = spec
  const mode = modeOfNamespace(spec.seed.ns)
  const seed = seedOf(spec.seed)
  const rBody = stream(seed, 'body')
  const rTempo = stream(seed, 'tempo')
  const rCam = stream(seed, 'camera')
  const rNoise = stream(seed, 'noise')
  const rOcc = stream(seed, 'occ')
  const rFault = stream(seed, 'faults')
  const rBoost = stream(seed, 'boost')

  const body = makeBody(rBody, mode)
  const style = drawStyle(ex, rBody, mode)
  const F: Factors = { ...drawFactors(ex, mode, rCam, rNoise, rOcc, rTempo, body), ...(spec.overrides ?? {}) }
  const nearTag: 'L' | 'R' = F.nearSide === 'left' ? 'L' : 'R'
  // 種目ごとの癖を、手前の側に合わせる
  if (ex === 'bss') style.frontNear = (style.frontNear === 1) === (nearTag === 'L') ? 1 : 0
  if (ex === 'curl' && style.single === 1) style.only = nearTag === 'L' ? 1 : 0
  const mTag = mainTag(ex, style, nearTag)
  const mainSide: SideLabel = mTag === 'L' ? 'left' : 'right'

  // --- 向き ---
  const yawRef = ex === 'lateral' ? 90 : 0
  const yawDeg = yawRef + F.phiDev + (nearTag === 'R' ? 180 : 0)
  const phiTrue = foldYaw(yawDeg)

  // --- テンポとレップごとの動かし方 ---
  const plan = drawTempo(rTempo, F.nReps, mode)
  const reps: RepParams[] = plan.reps.map((t, i) => {
    const x = F.nReps > 1 ? i / (F.nReps - 1) : 0
    const top = clamp(style.top + 0.8 * gauss(rTempo), 100, 179)
    const min = clamp(style.min + plan.depthDrop * x ** plan.fatigueP + 1.5 * gauss(rTempo), 15, top - 35)
    return { idx: i, top, min, eccS: t.eccS, conS: t.conS, holdBottom: t.holdBottom, holdTop: t.holdTop, f: {} }
  })
  const front = foldYaw(yawDeg) >= 65
  const faultPlan: { items: ReturnType<typeof planFaults>['items']; boosted?: boolean } = spec.noFaults ? { items: [] } : planFaults(rFault, ex, F.nReps, mode, front, rBoost)
  applyFaults(reps, faultPlan, ex)
  for (const rp of reps) rp.min = clamp(rp.min, 15, rp.top - 25)

  const prog = makeProgress(plan, reps, ex)
  const fps = F.fps
  const n = Math.floor(prog.total * fps) + 1
  const dtMs = 1000 / fps
  const times = Array.from({ length: n }, (_, i) => i * dtMs)

  // --- 構図の中心（立位の姿勢の中央）---
  const J0 = jointsAt(ex, body, style, { p: 0, frac: 0, rep: reps[0] })
  let cu = 0
  let cw = 0
  let cv = 0
  for (const j of JOINT_NAMES) {
    cu += J0[j][0]
    cw += J0[j][2]
    cv += J0[j][1]
  }
  const center = { u: cu / JOINT_NAMES.length, w: cw / JOINT_NAMES.length, v: cv / JOINT_NAMES.length }

  const camSpec: CameraSpec = {
    yawDeg, mirrored: F.mirrored, heightM: F.camHeight, distM: F.camDist, rollDeg: F.roll, pitchExtraDeg: F.pitchExtra,
    vfovDeg: F.vfov, aspect: F.aspect, fps, dropRate: F.dropRate, jitterMs: F.jitterMs, handheldDeg: F.handheldDeg,
    tiltErrDeg: F.tiltErr, tiltAvailable: F.tiltAvailable,
  }
  const rig = makeCamera(camSpec, n, center, rCam)

  const occCfg: OcclusionCfg = {
    limbR: F.limbR, plateDia: F.plateDia, bench: !!benchBox(ex, body, style),
    posts: Array.from({ length: F.posts }, () => uniform(rOcc, -0.3, 0.3)),
    nearTag, yawRad: yawDeg * RAD, enabled: F.occlusion,
  }
  if (!F.occlusion) { occCfg.posts = []; occCfg.plateDia = 0 }
  const box = benchBox(ex, body, style)

  const noiseCfg: NoiseCfg = {
    mode, sigmaC: F.sigmaC, sigmaW: F.sigmaW, tauMs: F.tauMs, smoothing: F.smoothing, speedK: F.speedK, lite: F.lite, farMult: 2,
    visNear: F.visNear, visFar: F.visFar, failRate: F.failRate, failMeanLen: F.failMeanLen, spikeRate: F.spikeRate,
    swapLambda: F.swapBase * ((1 + 2 * Math.cos(yawDeg * RAD) ** 2) / 3), driftLambda: F.driftLambda,
    confidentWrongP: F.confidentWrongP, worldXY: F.worldXY, worldZ: F.worldZ, worldTauMs: F.worldTauMs, worldScale: F.worldScale,
    worldFault: F.worldFault, bias: { hipFwd: F.hipFwd, hipUp: F.hipUp, kneeFwd: F.kneeFwd, elbowFwd: F.elbowFwd },
  }

  // --- 全コマの 3D → 投影 ---
  const NJ = JOINT_NAMES.length
  const mk = () => JOINT_NAMES.map(() => new Array<number>(n).fill(0))
  const xh = mk(), yh = mk(), Z = mk(), wx = mk(), wy = mk(), wz = mk(), occ = mk(), txh = mk(), tyh = mk()
  const aggs: RepAgg[] = reps.map(() => ({ minMain: Infinity, maxMain: -Infinity, min2d: Infinity, maxLean: 0, valgusMax: -Infinity, kneeAtMin: 180 }))
  for (let i = 0; i < n; i++) {
    const t = times[i] / 1000
    const pr = prog.at(t)
    const repIdx = Math.max(0, pr.rep)
    const kin = { p: pr.p, frac: pr.frac, rep: reps[repIdx], pR: ex === 'lateral' ? prog.at(Math.max(0, t - style.lagMs / 1000)).p : undefined }
    const J: Joints3D = jointsAt(ex, body, style, kin)
    const Jb = applyBias(J, noiseCfg.bias)
    const P = {} as Record<JointName, Projected>
    const Pb = {} as Record<JointName, Projected>
    for (const jn of JOINT_NAMES) {
      P[jn] = rig.project(J[jn], i)
      Pb[jn] = rig.project(Jb[jn], i)
    }
    const refX = (Pb.hipL.X + Pb.hipR.X) / 2
    const refY = (Pb.hipL.Y + Pb.hipR.Y) / 2
    const refZ = (Pb.hipL.Z + Pb.hipR.Z) / 2
    JOINT_NAMES.forEach((jn, j) => {
      xh[j][i] = Pb[jn].xh
      yh[j][i] = Pb[jn].yh
      Z[j][i] = Pb[jn].Z
      txh[j][i] = P[jn].xh
      tyh[j][i] = P[jn].yh
      wx[j][i] = Pb[jn].X - refX
      wy[j][i] = Pb[jn].Y - refY
      wz[j][i] = Pb[jn].Z - refZ
    })
    const o = occlusionAt(occCfg, P, {
      f: rig.f, distM: F.camDist, project: q => rig.project(q, i), barCenter: barCenter(ex, J, style), box,
    })
    o.forEach((v, j) => { occ[j][i] = v })
    // レップごとの集計（レップの動きの区間だけ）
    if (pr.rep >= 0 && (pr.kind === 'dec' || pr.kind === 'holdB' || pr.kind === 'inc')) {
      const a = aggs[pr.rep]
      const m3 = mainAngle(ex, J, mTag)
      const m2 = angle2D(ex, P, mTag)
      if (m3 < a.minMain) {
        a.minMain = m3
        a.kneeAtMin = (() => {
          const g = (nm: string) => J[`${nm}${mTag}` as JointName]
          const v1 = [g('hip')[0] - g('knee')[0], g('hip')[1] - g('knee')[1], g('hip')[2] - g('knee')[2]]
          const v2 = [g('ankle')[0] - g('knee')[0], g('ankle')[1] - g('knee')[1], g('ankle')[2] - g('knee')[2]]
          const d = v1[0] * v2[0] + v1[1] * v2[1] + v1[2] * v2[2]
          return Math.acos(clamp(d / (Math.hypot(...v1) * Math.hypot(...v2) || 1), -1, 1)) / RAD
        })()
      }
      a.maxMain = Math.max(a.maxMain, m3)
      a.min2d = Math.min(a.min2d, m2)
      a.maxLean = Math.max(a.maxLean, trunkLean3D(J))
      if (ex === 'squat') a.valgusMax = Math.max(a.valgusMax, valgus3D(J, mTag))
    }
  }
  // 相対速度（脚の長さ／秒）
  const speed = mk()
  for (let j = 0; j < NJ; j++) {
    for (let i = 1; i < n; i++) {
      const d = Math.hypot(txh[j][i] - txh[j][i - 1], tyh[j][i] - tyh[j][i - 1]) * fps
      const L = ((body.thigh + body.shin) * rig.f) / Z[j][i]
      speed[j][i] = d / L
    }
    speed[j][0] = speed[j][1] ?? 0
  }

  // --- ノイズ・失敗・外れ値 ---
  const near = (nm: string) => `${nm}${nearTag}` as JointName
  const relevantNames = isLegKey(ex) ? ['hip', 'knee', 'ankle'] : ['shoulder', 'elbow', 'wrist']
  const relevant = relevantNames.map(near)
  const legGroup = (['hipL', 'kneeL', 'ankleL', 'heelL', 'toeL'] as JointName[])
  const armGroup = (['shoulderL', 'elbowL', 'wristL'] as JointName[])
  const swapGroups = isLegKey(ex) ? [legGroup, legGroup, legGroup, armGroup] : [armGroup, armGroup, armGroup, legGroup]
  const driftJoints: JointName[] = isLegKey(ex) ? [near('knee'), near('ankle')] : [near('wrist'), near('elbow')]
  const rend = renderPoses({
    n, times, aspect: F.aspect, xh, yh, Z, wx, wy, wz, occ, speed, nearTag, relevant, swapGroups, driftJoints,
  }, noiseCfg, rNoise)

  // --- コマ落ち・時刻のゆらぎ ---
  const frames: SceneFrameV2[] = []
  let dropped = 0
  for (let i = 0; i < n; i++) {
    if (i > 0 && i < n - 1 && chance(rCam, F.dropRate)) { dropped++; continue }
    const jit = i === 0 ? 0 : uniform(rCam, -F.jitterMs, F.jitterMs)
    const t = Math.max(frames.length ? frames[frames.length - 1].t + 1 : 0, times[i] + jit)
    frames.push({ t, pose: rend.pose[i], world: rend.world[i], tiltDeg: rig.tilt(i) })
  }

  // --- 真値 ---
  const truthReps = buildTruth(ex, reps, prog.segs, plan.skew, aggs, faultPlan, spec.noFaults ?? false, prog.at)
  // 待機中の立位（最初の下ろしの 0.5 秒前）の姿勢から置き場所の真値
  const iStand = Math.max(0, Math.min(n - 1, Math.floor((plan.leadS - 0.5) * fps)))
  const placement = placementTruth(ex, mTag, nearTag, F, body, iStand, txh, tyh, occ, rig.trueTilt(iStand), phiTrue)

  const noiseBand = F.sigmaC * (F.lite ? 1.5 : 1) < 0.003 ? 'low' : F.sigmaC * (F.lite ? 1.5 : 1) < 0.0045 ? 'mid' : 'high'
  const aPhi = Math.abs(F.phiDev)
  const phiBand = aPhi < 10 ? '0-10' : aPhi < 20 ? '10-20' : aPhi < 30 ? '20-30' : aPhi < 45 ? '30-45' : '45+'
  let occFrames = 0
  const mainIdx = relevant.map(j => JOINT_NAMES.indexOf(j))
  for (let i = 0; i < n; i++) if (mainIdx.some(j => occ[j][i] > 0.3)) occFrames++
  const heightBand = body.H < 1.65 ? 'short' : body.H < 1.8 ? 'mid' : 'tall'
  return {
    version: GENERATOR_VERSION, ex, mode, seed, frames, aspect: F.aspect, fps, nearSide: F.nearSide, mainSide, leadS: plan.leadS,
    truth: { reps: truthReps, placement, phiTrue, worldOk: F.worldFault === 'none', boosted: faultPlan.boosted ?? false },
    factors: F,
    strata: { phiBand, noiseBand, occluded: occFrames / n > 0.05, swapped: rend.events.swaps > 0, heightBand },
    events: { ...rend.events, droppedFrames: dropped },
    body,
  }
}

type AtFn = ReturnType<typeof makeProgress>['at']

function buildTruth(
  ex: Ex, reps: RepParams[], segs: { t0: number; t1: number; kind: string; rep: number }[], _skew: number, aggs: RepAgg[],
  plan: { items: { def: { code: string }; reps: number[] }[] }, noFaults: boolean, at: AtFn,
): TruthRepV2[] {
  void _skew
  void noFaults
  const first = eccentricFirst(ex)
  const defs = faultDefsFor(ex)
  const out: TruthRepV2[] = []
  const FINE = 240
  reps.forEach((rp, i) => {
    const dec = segs.find(s => s.rep === i && s.kind === 'dec')!
    const holdB = segs.find(s => s.rep === i && s.kind === 'holdB')
    const inc = segs.find(s => s.rep === i && s.kind === 'inc')!
    const bottomT = ((holdB ? holdB.t0 : dec.t1) + (holdB ? holdB.t1 : inc.t0)) / 2
    // 解析的な主関節 θ(t) = top − p(top − min) を細かく見る
    const theta = (t: number) => rp.top - at(t).p * (rp.top - rp.min)
    const t0 = dec.t0 - 0.3
    const t1 = inc.t1 + 0.3
    const m = Math.floor((t1 - t0) * FINE)
    const ts: number[] = []
    const th: number[] = []
    for (let k = 0; k <= m; k++) {
      const t = Math.max(0, t0 + k / FINE)
      ts.push(t)
      th.push(theta(t))
    }
    // 定義 B：伸びきり − 3° を下回った最後・上回った最初の時刻
    const lim = rp.top - 3
    let sB = dec.t0
    for (let k = 0; k <= m; k++) if (ts[k] <= bottomT && th[k] >= lim) sB = ts[k]
    let eB = inc.t1
    for (let k = m; k >= 0; k--) if (ts[k] >= bottomT && th[k] >= lim) eB = ts[k]
    // 定義 A：角速度が局面の最大の 5% を超えた・下回った時刻
    const phaseA = (a: number, b: number) => {
      let vmax = 0
      const v: number[] = []
      for (let k = 1; k <= m; k++) {
        const vv = Math.abs(th[k] - th[k - 1]) * FINE
        v[k] = vv
        if (ts[k] >= a && ts[k] <= b) vmax = Math.max(vmax, vv)
      }
      let s = a
      let e = b
      for (let k = 1; k <= m; k++) if (ts[k] >= a && ts[k] <= b && v[k] > 0.05 * vmax) { s = ts[k]; break }
      for (let k = m; k >= 1; k--) if (ts[k] >= a && ts[k] <= b && v[k] > 0.05 * vmax) { e = ts[k]; break }
      return { s, e }
    }
    const pd = phaseA(dec.t0, dec.t1)
    const pi = phaseA(inc.t0, inc.t1)
    const decA = pd.e - pd.s
    const incA = pi.e - pi.s
    const decB = bottomT - sB
    const incB = eB - bottomT
    const ag = aggs[i]
    // 崩れの量とラベル
    const faults: Record<string, TruthFault> = {}
    const base = aggs[0]
    for (const d of defs) {
      const injected = !!rp.f[`inj:${d.code}`]
      let v = 0
      switch (`${ex}:${d.code}`) {
        case 'squat:shallow': case 'bss:shallow': case 'ohp:shallow': case 'ohext:shallow': v = 180 - ag.minMain; break
        case 'squat:forward-lean': v = ag.maxLean; break
        case 'squat:heel-lift': v = rp.f.heelLift ?? 0; break
        case 'squat:knee-valgus': v = Number.isFinite(ag.valgusMax) ? ag.valgusMax : 0; break
        case 'bench:shallow': case 'curl:partial-top': v = ag.minMain; break
        case 'bench:hip-rise': v = rp.f.hipRise ?? 0; break
        case 'bench:bar-drift': v = rp.f.barDrift ?? 0; break
        case 'rdl:knee-bend': v = ag.kneeAtMin; break
        case 'rdl:shallow-hinge': v = ag.minMain - base.minMain; break
        case 'ohp:lean-back': v = rp.f.leanBack ?? 0; break
        case 'lateral:swing': case 'pulldown:swing': case 'curl:swing': v = rp.f.swing ?? 0; break
        case 'pulldown:partial-top': case 'curl:partial-bottom': v = ag.maxMain; break
        case 'ohext:elbow-drift': case 'curl:elbow-forward': v = rp.f.armSwing ?? 0; break
        default: break
      }
      if (d.code === 'fast-down') v = rp.eccS
      if (d.code === 'rom-drop') v = (ag.maxMain - ag.minMain) / Math.max(1e-6, base.maxMain - base.minMain)
      faults[d.code] = { value: v, level: levelOf(d, v, injected), injected }
    }
    void plan
    out.push({
      index: i + 1, startA: pd.s, endA: pi.e, startB: sB, endB: eB, bottomT,
      eccA: first ? decA : incA, conA: first ? incA : decA, eccB: first ? decB : incB, conB: first ? incB : decB,
      angle3d: ag.minMain, angle2d: ag.min2d, top3d: ag.maxMain, faults,
    })
  })
  return out
}

/** 待機中の立位の姿勢（ノイズなし）から、置き場所の真の判定を出す。判定の定数はアプリ（placement.ts）のものを使う */
function placementTruth(
  ex: Ex, _mTag: 'L' | 'R', nearTag: 'L' | 'R', F: Factors, body: BodyV2, i: number,
  txh: number[][], tyh: number[][], occ: number[][], tiltTrue: number, phiTrue: number,
): PlacementTruth {
  void _mTag
  void body
  const reasons: string[] = []
  let worst: 'ok' | 'caution' | 'ng' = 'ok'
  const add = (lv: 'caution' | 'ng', why: string) => {
    reasons.push(`${why}:${lv}`)
    if (lv === 'ng' || worst === 'ok') worst = lv === 'ng' ? 'ng' : worst
    if (lv === 'caution' && worst === 'ok') worst = 'caution'
  }
  const idx = (nm: string) => JOINT_NAMES.indexOf(`${nm}${nearTag}` as JointName)
  const noseI = JOINT_NAMES.indexOf('nose')
  const joints = CONFIG[ex].joints
  const aspect = F.aspect
  const nx = (j: number) => 0.5 + txh[j][i] / aspect
  const ny = (j: number) => 0.5 + tyh[j][i]
  // 枠の余白
  let margin = Infinity
  const chk = (x: number, y: number) => { margin = Math.min(margin, x, 1 - x, y, 1 - y) }
  for (const jn of joints) chk(nx(idx(jn)), ny(idx(jn)))
  const sh = idx('shoulder')
  const el = idx('elbow')
  const wr = idx('wrist')
  const armLen = Math.hypot(txh[sh][i] - txh[el][i], tyh[sh][i] - tyh[el][i]) + Math.hypot(txh[el][i] - txh[wr][i], tyh[el][i] - tyh[wr][i])
  let distance: number
  if (isLegKey(ex)) {
    chk(nx(noseI), ny(noseI))
    const toe = JOINT_NAMES.indexOf(`toe${nearTag}` as JointName)
    chk(nx(toe), ny(toe))
    distance = ny(idx('ankle')) - ny(noseI)
  } else {
    distance = armLen
    if (ex === 'ohp' || ex === 'pulldown' || ex === 'ohext') chk(nx(sh), ny(sh) - armLen)
    if (ex === 'lateral') {
      for (const t of ['L', 'R']) {
        const s = JOINT_NAMES.indexOf(`shoulder${t}` as JointName)
        chk(0.5 + (txh[s][i] - armLen) / aspect, ny(s))
        chk(0.5 + (txh[s][i] + armLen) / aspect, ny(s))
      }
    }
  }
  if (margin < FRAME_MARGIN) add('ng', 'frame')
  if (isLegKey(ex)) {
    if (distance < LEG_DIST_EXTREME) add('ng', 'far')
    else if (distance < LEG_DIST_MIN) add('caution', 'far')
    else if (distance > LEG_DIST_MAX) add('caution', 'near')
  } else if (distance < ARM_DIST_EXTREME) add('ng', 'far')
  else if (distance < ARM_DIST_MIN) add('caution', 'far')
  const v = viewOkFromPhi(phiTrue, ex)
  if (v !== 'ok') add(v, 'view')
  if (F.tiltAvailable) {
    const lv = tiltLevel(tiltTrue)
    if (lv !== 'ok') add(lv, 'tilt')
  }
  const maxOcc = Math.max(...joints.map(jn => occ[idx(jn)][i]))
  if (maxOcc >= 0.5) add('ng', 'hidden')
  else if (maxOcc >= 0.2) add('caution', 'hidden')
  return { level: worst, reasons }
}

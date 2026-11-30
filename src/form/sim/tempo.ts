/**
 * 試験専用：テンポ・速度の形・疲労・レップごとのばらつき。
 * 数値はすべて【設計値・暫定】（仕様 1.3 節）。論文の値ではない。
 *
 * 進み具合 p：0＝主関節が伸びた側、1＝最下点（主関節が最小）。
 * 区間の並び（1 レップ）：角度が減る区間（dec）→ 最下点の止め → 角度が増える区間（inc）→ 上の止め。
 * 下ろす（eccentric）が前半の種目は dec＝下ろす・inc＝上げる。カール・サイドレイズ・プルダウンは dec＝上げる・引く側。
 */
import type { Ex, GenMode, RepParams, ShapeKind } from './types'
import { chance, clamp, gauss, pick, uniform } from './random'
import type { Rng } from './random'

/** 下ろす（角度が減る）側が前半の種目 */
export function eccentricFirst(ex: Ex): boolean {
  return !(ex === 'curl' || ex === 'lateral' || ex === 'pulldown')
}

export interface TempoPlan {
  leadS: number
  tailS: number
  shape: ShapeKind
  /** スティッキング：上げる局面の進み具合（0〜1）と、そこでの速度の落ち込み（0〜1） */
  stickAt: number
  stickDepth: number
  /** 非対称の形のゆがみ（x^skew） */
  skew: number
  reps: { eccS: number; conS: number; holdBottom: number; holdTop: number }[]
  /** 疲労で最下点が浅くなる量（度）の最終値と指数 */
  depthDrop: number
  fatigueP: number
}

export function drawTempo(r: Rng, n: number, mode: GenMode): TempoPlan {
  const ecc0 = uniform(r, 0.8, 3.0)
  const con0 = uniform(r, 0.5, 2.0)
  const holdB = chance(r, 0.5) ? 0 : uniform(r, 0.1, 0.8)
  const holdT = uniform(r, 0.3, 2.0)
  const cv = uniform(r, 0.05, 0.15)
  // セット最後の速度低下 20〜50% ＝ 時間が 1/(1−L) 倍
  const L = uniform(r, 0.2, 0.5)
  const f = L / (1 - L)
  const p = uniform(r, 1, 2)
  const reps: TempoPlan['reps'] = []
  for (let i = 0; i < n; i++) {
    const x = n > 1 ? i / (n - 1) : 0
    const fat = 1 + f * x ** p
    reps.push({
      eccS: clamp(ecc0 * (1 + cv * gauss(r)), 0.5, 4),
      conS: clamp(con0 * fat * (1 + cv * gauss(r)), 0.4, 4.5),
      holdBottom: holdB === 0 ? 0 : clamp(holdB * (1 + cv * gauss(r)), 0, 0.8),
      holdTop: clamp(holdT * (1 + cv * gauss(r)), 0.2, 2.5),
    })
  }
  // 速度の形：A は余弦 50%・最小ジャーク 25%・スティッキング 25%。B は余弦を使わない
  const shape: ShapeKind = mode === 'A'
    ? pick(r, ['cos', 'cos', 'minjerk', 'sticking'] as const)
    : pick(r, ['minjerk', 'asym', 'sticking'] as const)
  return {
    leadS: uniform(r, 1.2, 3), tailS: uniform(r, 0.5, 2),
    shape, stickAt: uniform(r, 0.3, 0.5), stickDepth: uniform(r, 0.3, 0.6),
    skew: shape === 'asym' ? uniform(r, 0.55, 0.75) : 1,
    reps, depthDrop: uniform(r, 0, 10), fatigueP: p,
  }
}

type Shape = (x: number) => number

/** 区間の進み具合の関数（0→1 の単調増加）。sticking が true のときだけスティッキングの落ち込みを入れる */
export function shapeFn(plan: TempoPlan, sticking: boolean): Shape {
  const cos: Shape = x => 0.5 * (1 - Math.cos(Math.PI * x))
  const mj: Shape = x => x * x * x * (10 - 15 * x + 6 * x * x)
  const warp = (s: Shape): Shape => x => s(Math.pow(clamp(x, 0, 1), plan.skew))
  if (plan.shape === 'minjerk') return mj
  if (plan.shape === 'asym') return warp(cos)
  if (plan.shape === 'sticking' && sticking) return stickingShape(plan.stickAt, plan.stickDepth)
  return cos
}

/** 位置 s0 で速度が (1−depth) 倍に落ちる形。位置の関数としての速度 V(s) を時間に積分して逆引きする */
function stickingShape(s0: number, depth: number): Shape {
  const N = 200
  const cum = new Float64Array(N + 1)
  for (let i = 1; i <= N; i++) {
    const s = (i - 0.5) / N
    const v = (Math.sin(Math.PI * s) + 0.08) * (1 - depth * Math.exp(-(((s - s0) / 0.07) ** 2)))
    cum[i] = cum[i - 1] + 1 / N / v
  }
  const total = cum[N]
  return x => {
    const target = clamp(x, 0, 1) * total
    let lo = 0
    let hi = N
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1
      if (cum[mid] <= target) lo = mid
      else hi = mid
    }
    const span = cum[hi] - cum[lo]
    return (lo + (span > 0 ? (target - cum[lo]) / span : 0)) / N
  }
}

export type PhaseKind = 'lead' | 'dec' | 'holdB' | 'inc' | 'holdT' | 'tail'
export interface Seg { t0: number; t1: number; kind: PhaseKind; rep: number }

/** 時間割（各レップの区間）。最後の上の止めは tail にまとめる */
export function buildSegments(plan: TempoPlan, reps: RepParams[], ex: Ex): { segs: Seg[]; total: number } {
  const first = eccentricFirst(ex)
  const segs: Seg[] = []
  let t = 0
  segs.push({ t0: 0, t1: plan.leadS, kind: 'lead', rep: -1 })
  t = plan.leadS
  reps.forEach((rp, i) => {
    const dec = first ? rp.eccS : rp.conS
    const inc = first ? rp.conS : rp.eccS
    segs.push({ t0: t, t1: t + dec, kind: 'dec', rep: i })
    t += dec
    if (rp.holdBottom > 0) {
      segs.push({ t0: t, t1: t + rp.holdBottom, kind: 'holdB', rep: i })
      t += rp.holdBottom
    }
    segs.push({ t0: t, t1: t + inc, kind: 'inc', rep: i })
    t += inc
    if (i < reps.length - 1) {
      segs.push({ t0: t, t1: t + rp.holdTop, kind: 'holdT', rep: i })
      t += rp.holdTop
    }
  })
  segs.push({ t0: t, t1: t + plan.tailS, kind: 'tail', rep: reps.length - 1 })
  return { segs, total: t + plan.tailS }
}

export interface Progress {
  /** 0＝伸びた側、1＝最下点 */
  p: number
  /** レップの中の経過（0〜1。レップ外は 0） */
  frac: number
  rep: number
  kind: PhaseKind
}

/** 時間 t（秒）での進み具合。時間は単調に増える呼び出しを想定した線形探索（毎回先頭から探しても十分速い） */
export function makeProgress(plan: TempoPlan, reps: RepParams[], ex: Ex): { at: (t: number) => Progress; total: number; segs: Seg[] } {
  const { segs, total } = buildSegments(plan, reps, ex)
  const first = eccentricFirst(ex)
  const sEcc = shapeFn(plan, false)
  const sCon = shapeFn(plan, true)
  // 上げる（concentric）側の形：前半（角度が減る）の種目では dec
  const decShape = first ? sEcc : sCon
  const incShape = first ? sCon : sEcc
  let cursor = 0
  const repStart = new Map<number, number>()
  const repEnd = new Map<number, number>()
  for (const s of segs) {
    if (s.rep < 0 || s.kind === 'tail' || s.kind === 'lead') continue
    if (!repStart.has(s.rep)) repStart.set(s.rep, s.t0)
    if (s.kind === 'inc') repEnd.set(s.rep, s.t1)
  }
  const at = (t: number): Progress => {
    if (t < segs[cursor].t0) cursor = 0
    while (cursor < segs.length - 1 && t >= segs[cursor].t1) cursor++
    const s = segs[cursor]
    const x = s.t1 > s.t0 ? clamp((t - s.t0) / (s.t1 - s.t0), 0, 1) : 0
    let p = 0
    if (s.kind === 'dec') p = decShape(x)
    else if (s.kind === 'holdB') p = 1
    else if (s.kind === 'inc') p = 1 - incShape(x)
    let frac = 0
    if (s.rep >= 0 && s.kind !== 'tail' && s.kind !== 'lead') {
      const a = repStart.get(s.rep) ?? s.t0
      const b = repEnd.get(s.rep) ?? s.t1
      frac = b > a ? clamp((t - a) / (b - a), 0, 1) : 0
    }
    return { p, frac, rep: s.rep, kind: s.kind }
  }
  return { at, total, segs }
}

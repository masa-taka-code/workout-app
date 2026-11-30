/**
 * 試験専用：1 セット分の姿勢データを、アプリの計算（RepTracker → analyzeSet、judgePlacement、judgeWorldTrust）に通して、
 * 真値と比べた行（セット行・レップ行）を作る。アプリの流れ（components/FormCheck.tsx）に合わせる：
 * 待機中の直近 1 秒で置き場所を判定し、立位の基準（standingSnapshot）を取り、計測中は直近 1 秒の窓で置き場所を判定して
 * 各コマに渡す（判定は約 0.25 秒おき＝計算を軽くするための間引き）。
 */
import { analyzeSet } from '../analysis'
import { matchReps } from '../answerKey'
import { RepTracker } from '../engine'
import { toAspectCorrected } from '../geometry'
import { judgePlacement, PlacementWindow, standingSnapshot } from '../placement'
import type { PlacementSample } from '../placement'
import { judgeWorldTrust } from '../world'
import { faultDefsFor, LEVELS } from '../sim/faults'
import type { SceneV2 } from '../sim/scene'
import type { Ex } from '../sim/types'
import type { FormContext, RepResult } from '../types'
import { SAFETY_CODES } from '../advice'
import { SAFETY_MAX_ESTIMATED } from '../analysis'

export interface SetRow {
  ex: Ex
  ns: string
  cell: number
  set: number
  seed: number
  nTrue: number
  nApp: number
  matched: number
  /** 数えた回数＝真の回数 */
  ok: 0 | 1
  phiTrue: number
  phiBand: string
  fps: number
  noiseBand: string
  smoothing: string
  occluded: 0 | 1
  swapped: 0 | 1
  heightBand: string
  handheld: 0 | 1
  lite: 0 | 1
  nearSide: string
  mirrored: 0 | 1
  /** 置き場所：真の段階と、アプリの判定（待機中の窓） */
  plTruth: string
  plJudged: string
  /** world：真（崩れなし）か、アプリが信用したか（セット全体） */
  worldOk: 0 | 1
  worldTrust: 0 | 1
  /** 向き：真の φ と、アプリが出した φ（レップの中央値）。出ていなければ -1 */
  phiApp: number
  viewApp: string
  ms: number
}

export interface RepRow {
  /** セット行の添字（JSON にするとき付け替える） */
  s: SetRow
  /** 真のレップ番号（1 始まり） */
  ti: number
  /** 主関節の最小角：3D の真値・ノイズなしの 2D の真値・アプリの値 */
  a: number
  b: number
  c: number
  /** 最下点の時刻（秒）：真・アプリ */
  tt: number
  ta: number
  /** 下ろす・上げる秒数：真（定義 B・A）とアプリ */
  eB: number
  cB: number
  eA: number
  cA: number
  ea: number
  ca: number
  conf: number
  /** 信頼度 0.6 以上かつ置き場所 ng でない（減点・崩れの判定に使われた）か */
  use: 0 | 1
  /** placementOk：1＝true、0＝false、-1＝判定なし */
  pl: -1 | 0 | 1
  er: number
  be: 0 | 1
  mir: 0 | 1
  view: string
  vok: string
  /** worldTrust（1/0/-1） */
  wt: -1 | 0 | 1
  phi: number
  /** 種目の崩れの code 順の、真のラベル（LEVELS の添字）・検出の有無・判定の対象だったか（各 1 文字） */
  lv: string
  dt: string
  jd: string
}

export const codesOf = (ex: Ex): string[] => faultDefsFor(ex).map(d => d.code)

/** 判定の対象にしたレップか：信頼度・置き場所を通っている。安全に関わる崩れは推定が多いレップを除く。正面でしか判定しない崩れは正面のみ */
function judgedFor(code: string, r: RepResult): boolean {
  const m = r.metrics
  if (m && (m.confidence < 0.6 || m.placementOk === false)) return false
  if (m && SAFETY_CODES.includes(code) && (m.estimatedRatio ?? 0) >= SAFETY_MAX_ESTIMATED) return false
  if (code === 'knee-valgus' && !(m?.view === 'front' && m.viewOk === 'ok')) return false
  return true
}

export function runSet(sc: SceneV2, ns: string, cell: number, set: number): { set: SetRow; reps: RepRow[] } {
  const t0 = performance.now()
  const key = sc.ex
  const frames = sc.frames
  const aspect = sc.aspect
  const leadMs = sc.leadS * 1000
  const corrected = (f: (typeof frames)[number]) => (f.pose ? toAspectCorrected(f.pose, aspect) : undefined)

  // 待機中：直近 1 秒の立位で置き場所を判定し、立位の基準を取る
  const stand: PlacementSample[] = frames
    .filter(f => f.t >= leadMs - 1100 && f.t < leadMs - 100)
    .map(f => ({ t: f.t, pose: corrected(f), world: f.world, tiltDeg: f.tiltDeg }))
  const standJudge = stand.length > 0 ? judgePlacement(key, stand, { aspect }) : { level: 'hidden' as const, reasons: [] }
  const snap = stand.length > 0 ? standingSnapshot(key, stand) : undefined
  const fixed = snap ? { tiltDeg: snap.tiltDeg, segLen: snap.segA + snap.segB } : {}

  const tracker = new RepTracker(key)
  tracker.setRefLengths(snap?.segA, snap?.segB)
  const win = new PlacementWindow()
  const every = Math.max(1, Math.round(sc.fps / 4))
  let level = standJudge.level
  let k = 0
  for (const f of frames) {
    if (f.t < leadMs - 1100) continue
    const pose = corrected(f)
    win.push({ t: f.t, pose, world: f.world, tiltDeg: f.tiltDeg })
    if (k++ % every === 0) level = win.judge(key, { aspect, fixed }).level
    tracker.push(pose, f.t, f.world, { placement: level, tiltDeg: fixed.tiltDeg })
  }
  const reps = tracker.flush()
  const ctx: FormContext = { key, exerciseId: key, weight: 0, history: [], tiltUnknown: fixed.tiltDeg === undefined, standing: snap }
  const report = analyzeSet(reps, ctx)

  // world の判定（セット全体）
  const wt = judgeWorldTrust(key, frames.map(f => ({ world: f.world })), { side: sc.mainSide })

  // レップの対応付け（最下点の時刻が ±0.5 秒以内）
  const truth = sc.truth.reps
  const m = matchReps(reps.map(r => r.bottomT ?? 0), truth.map(r => r.bottomT))
  const codes = codesOf(key)
  const detectedBy = new Map<string, Set<number>>()
  for (const f of report.faults) detectedBy.set(f.code, new Set(f.reps))

  const phis = reps.map(r => r.metrics?.phiDeg).filter((v): v is number => v !== undefined).sort((a, b) => a - b)
  const views = reps.map(r => r.metrics?.view ?? 'unknown')
  const viewApp = mode(views) ?? 'none'
  const F = sc.factors
  const setRow: SetRow = {
    ex: key, ns, cell, set, seed: sc.seed, nTrue: truth.length, nApp: reps.length, matched: m.pairs.length,
    ok: reps.length === truth.length ? 1 : 0,
    phiTrue: sc.truth.phiTrue, phiBand: sc.strata.phiBand, fps: F.fps, noiseBand: sc.strata.noiseBand, smoothing: F.smoothing,
    occluded: sc.strata.occluded ? 1 : 0, swapped: sc.strata.swapped ? 1 : 0, heightBand: sc.strata.heightBand,
    handheld: F.handheldDeg > 0 ? 1 : 0, lite: F.lite ? 1 : 0, nearSide: sc.nearSide, mirrored: F.mirrored ? 1 : 0,
    plTruth: sc.truth.placement.level, plJudged: standJudge.level,
    worldOk: sc.truth.worldOk ? 1 : 0, worldTrust: wt.trust ? 1 : 0,
    phiApp: phis.length ? phis[phis.length >> 1] : -1, viewApp, ms: 0,
  }
  const rows: RepRow[] = []
  for (const [ai, ti] of m.pairs) {
    const r = reps[ai]
    const t = truth[ti]
    const mt = r.metrics
    const defs = faultDefsFor(key)
    let lv = ''
    let dt = ''
    let jd = ''
    defs.forEach(d => {
      lv += LEVELS.indexOf(t.faults[d.code].level)
      dt += detectedBy.get(d.code)?.has(r.index) ? '1' : '0'
      jd += judgedFor(d.code, r) ? '1' : '0'
    })
    rows.push({
      s: setRow, ti: t.index, a: t.angle3d, b: t.angle2d, c: r.minAngle, tt: t.bottomT, ta: r.bottomT ?? NaN,
      eB: t.eccB, cB: t.conB, eA: t.eccA, cA: t.conA, ea: r.eccentricSec, ca: r.concentricSec,
      conf: mt?.confidence ?? 0,
      use: mt && (mt.confidence < 0.6 || mt.placementOk === false) ? 0 : 1,
      pl: mt?.placementOk === undefined ? -1 : mt.placementOk ? 1 : 0,
      er: mt?.estimatedRatio ?? 0, be: mt?.bottomEstimated ? 1 : 0, mir: mt?.mirrored ? 1 : 0,
      view: mt?.view ?? 'unknown', vok: mt?.viewOk ?? 'caution',
      wt: mt?.worldTrust === undefined ? -1 : mt.worldTrust ? 1 : 0,
      phi: mt?.phiDeg ?? -1, lv, dt, jd,
    })
  }
  setRow.ms = Math.round((performance.now() - t0) * 10) / 10
  void codes
  return { set: setRow, reps: rows }
}

function mode(xs: string[]): string | undefined {
  const c = new Map<string, number>()
  for (const x of xs) c.set(x, (c.get(x) ?? 0) + 1)
  let best: string | undefined
  let bn = 0
  for (const [k, n] of c) if (n > bn) { best = k; bn = n }
  return best
}

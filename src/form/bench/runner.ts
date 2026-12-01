/**
 * 試験専用：1 セット分の姿勢データを、アプリの計算（RepTracker → analyzeSet、judgePlacement、judgeWorldTrust）に通して、
 * 真値と比べた行（セット行・レップ行）を作る。アプリの流れ（components/FormCheck.tsx）に合わせる：
 * 待機中の直近 1 秒で置き場所を判定し、立位の基準（standingSnapshot）を取り、計測中は直近 1 秒の窓で置き場所を判定して
 * 各コマに渡す（判定は約 0.25 秒おき＝計算を軽くするための間引き）。
 */
import { analyzeSet } from '../analysis'
import { buildBaseline } from '../baseline'
import { matchReps } from '../answerKey'
import { RepTracker } from '../engine'
import { toAspectCorrected } from '../geometry'
import { judgePlacement, PlacementWindow, standingSnapshot } from '../placement'
import type { PlacementSample } from '../placement'
import { judgeWorldTrust } from '../world'
import { faultDefsFor, LEVELS } from '../sim/faults'
import type { SceneV2 } from '../sim/scene'
import type { Ex } from '../sim/types'
import type { FormContext, PersonalBaseline, RepResult, StandingSnapshot } from '../types'
import { SAFETY_CODES } from '../advice'
import { resolveTuning } from '../tuning'
import type { FormTuning } from '../tuning'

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
  /** g2：world の崩れの種類（none・flat・noisy・flip）。flip は z の符号反転で、アプリの使い方では無害（world.ts・measure.ts は |Δz| か符号の組だけを使う） */
  worldFault: string
  /** g2：置き場所の真の理由。真の段階を決めた理由（frame・far・near・view・tilt・hidden）を「理由:段階」で '+' 連結。なければ '-' */
  plWhy: string
  /** g2：アプリが待機中の判定で挙げた理由の code を '+' 連結。なければ '-' */
  plJudgedWhy: string
  /** g2：安全に関わる崩れを強制で入れたセットか（入れなかったセットは自然な分布） */
  boosted: 0 | 1
  /** g2：真のレップすべて（アプリが数えられなかったものも含む）の、崩れごとの段階別の数。code 順に「なし,軽い,境目,はっきり」を ';' で連結 */
  truthLv: string
  /** g2：同じ人の基準セット（崩れなし 5 レップ）から自分の基準を作れたか */
  hasBase: 0 | 1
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
  /** g2：自分の基準を渡したときの検出の有無（dt と同じ並び）。基準が作れなかったセットは dt と同じ */
  dtP: string
  /** 後半：回数のみのレップ（1）・バーの高さで数えたレップ（1）。どちらも角度 c は出していない（NaN） */
  co: 0 | 1
  bar: 0 | 1
}

export const codesOf = (ex: Ex): string[] => faultDefsFor(ex).map(d => d.code)

/** 判定の対象にしたレップか：信頼度・置き場所を通っている。安全に関わる崩れは推定が多いレップを除く。正面でしか判定しない崩れは正面のみ */
function judgedFor(code: string, r: RepResult, T: FormTuning): boolean {
  const m = r.metrics
  if (m && (m.confidence < T.MIN_CONFIDENCE || m.placementOk === false)) return false
  if (m && SAFETY_CODES.includes(code) && (m.estimatedRatio ?? 0) >= T.SAFETY_MAX_ESTIMATED) return false
  if (code === 'knee-valgus' && !(m?.view === 'front' && m.viewOk === 'ok')) return false
  return true
}

interface Tracked {
  reps: RepResult[]
  snap: StandingSnapshot | undefined
  standJudge: { level: string; reasons: { kind: string; severity: string }[] }
  fixed: { tiltDeg?: number; segLen?: number }
}

/** 1 セット分の姿勢データを RepTracker に通す（アプリの流れ。待機中の立位 → 計測中の窓の判定） */
function trackScene(sc: SceneV2, tuning?: Partial<FormTuning>): Tracked {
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

  const tracker = new RepTracker(key, undefined, tuning)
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
  return { reps: tracker.flush(), snap, standJudge: standJudge as Tracked['standJudge'], fixed }
}

/** 同じ人の基準セット（崩れなしの 5 レップ）から、アプリと同じ手順で自分の基準を作る。作れなければ undefined */
function personalFrom(baseSc: SceneV2 | undefined, tuning?: Partial<FormTuning>): PersonalBaseline | undefined {
  if (!baseSc) return undefined
  const t = trackScene(baseSc, tuning)
  const r = buildBaseline(baseSc.ex, t.reps, { weight: 0, standing: t.snap, date: '2026-01-01' })
  return 'baseline' in r ? r.baseline : undefined
}

export interface RunOpts {
  /** 調整の対象の定数の差し替え（tune.ts が環境変数 BENCH_TUNING で渡す） */
  tuning?: Partial<FormTuning>
  /** 同じ人の基準セット（崩れなし・5 レップ）。あれば、自分の基準を渡したときの検出も記録する */
  baseSc?: SceneV2
}

export function runSet(sc: SceneV2, ns: string, cell: number, set: number, opts: RunOpts = {}): { set: SetRow; reps: RepRow[] } {
  const t0 = performance.now()
  const key = sc.ex
  const frames = sc.frames
  const tuning = opts.tuning
  const T = resolveTuning(tuning)
  const { reps, snap, standJudge, fixed } = trackScene(sc, tuning)
  const ctx: FormContext = { key, exerciseId: key, weight: 0, history: [], tiltUnknown: fixed.tiltDeg === undefined, standing: snap, ...(tuning ? { tuning } : {}) }
  const report = analyzeSet(reps, ctx)
  const personal = personalFrom(opts.baseSc, tuning)
  const reportP = personal ? analyzeSet(reps, { ...ctx, personal }) : report

  // world の判定（セット全体）
  const wt = judgeWorldTrust(key, frames.map(f => ({ world: f.world })), { side: sc.mainSide })

  // レップの対応付け（最下点の時刻が ±0.5 秒以内）
  const truth = sc.truth.reps
  const m = matchReps(reps.map(r => r.bottomT ?? 0), truth.map(r => r.bottomT))
  const codes = codesOf(key)
  const detectedBy = new Map<string, Set<number>>()
  for (const f of report.faults) detectedBy.set(f.code, new Set(f.reps))
  const detectedByP = new Map<string, Set<number>>()
  for (const f of reportP.faults) detectedByP.set(f.code, new Set(f.reps))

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
    worldOk: sc.truth.worldOk ? 1 : 0, worldTrust: wt.trust ? 1 : 0, worldFault: F.worldFault,
    plWhy: sc.truth.placement.reasons.length ? sc.truth.placement.reasons.join('+') : '-',
    plJudgedWhy: standJudge.reasons.length ? standJudge.reasons.map(x => `${x.kind}:${x.severity}`).join('+') : '-',
    boosted: sc.truth.boosted ? 1 : 0, hasBase: personal ? 1 : 0,
    truthLv: faultDefsFor(key).map(d => LEVELS.map(l => truth.filter(t => t.faults[d.code].level === l).length).join(',')).join(';'),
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
    let dtP = ''
    defs.forEach(d => {
      lv += LEVELS.indexOf(t.faults[d.code].level)
      dt += detectedBy.get(d.code)?.has(r.index) ? '1' : '0'
      jd += !r.countOnly && judgedFor(d.code, r, T) ? '1' : '0'
      dtP += detectedByP.get(d.code)?.has(r.index) ? '1' : '0'
    })
    rows.push({
      // 回数のみのレップと、バーの高さで数えた bench・pulldown は、角度を出していない（画面にも出さない）ので c は NaN（試験的な 3D 角度があればそれ）
      s: setRow, ti: t.index, a: t.angle3d, b: t.angle2d, c: r.countOnly ? NaN : mt?.barCounted ? (mt.angle3dBottom ?? NaN) : r.minAngle, tt: t.bottomT, ta: r.bottomT ?? NaN,
      eB: t.eccB, cB: t.conB, eA: t.eccA, cA: t.conA, ea: r.countOnly ? NaN : r.eccentricSec, ca: r.countOnly ? NaN : r.concentricSec,
      conf: mt?.confidence ?? 0,
      use: r.countOnly || (mt && (mt.confidence < T.MIN_CONFIDENCE || mt.placementOk === false)) ? 0 : 1,
      pl: mt?.placementOk === undefined ? -1 : mt.placementOk ? 1 : 0,
      er: mt?.estimatedRatio ?? 0, be: mt?.bottomEstimated ? 1 : 0, mir: mt?.mirrored ? 1 : 0,
      view: mt?.view ?? 'unknown', vok: mt?.viewOk ?? 'caution',
      wt: mt?.worldTrust === undefined ? -1 : mt.worldTrust ? 1 : 0,
      phi: mt?.phiDeg ?? -1, lv, dt, jd, dtP, co: r.countOnly ? 1 : 0, bar: mt?.barCounted ? 1 : 0,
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

/**
 * フォーム採点の計算（純粋なロジック。React・MediaPipe に依存しない）。
 * 画面側が使うのは formKeyFor / setupGuide / RepTracker / summarizeSet / baselineFrom だけ。
 */
import type { Exercise } from '../types'
import type {
  Baseline, FormExerciseKey, FrameResult, Issue, JointSource, Landmark, Phase, Pose, RepResult, SetSummary,
} from './types'
import { CONFIG, MAIN_JOINTS, SIDE_INDEX, computeAngles, computeMainAngle, formIssues, isLegKey, makeIssue } from './rules'
import type { Joint, RepStats, Side } from './rules'
import { LM } from './types'
import { tiltFromVertical } from './geometry'
import { MIRROR_KEYS, isAngleOutOfRange, isOutlierLength, refineRep } from './fill'
import { fitBottom, noiseSd, p80median, reboundBounds } from './bottom'
import { resolveTuning } from './tuning'
import type { FormTuning } from './tuning'
import { barHeightRaw, isBarKey, makeFrame, measureRep, median } from './measure'
import type { MeasureFrame, SetStats } from './measure'
import type { PlacementLevel } from './placement'
import { correctTilt, needsTiltCorrection } from './tilt'
import { judgeWorldTrust } from './world'

/**
 * 調整の対象の定数（MEDIAN_WINDOW・START_DROP・TOP_TOLERANCE・POST_WAIT_MS・SPIKE_RESYNC・OUTLIER_STREAK_RESET など）は tuning.ts に移した。
 * 値と意味はそちらを見る（既定値は移す前と同じ。すべて設計値・暫定で、論文の値ではない）。
 */
const SIDE_SWITCH_MARGIN = 0.1
/** 時間計測の起点をさかのぼるための角度の履歴の長さ（ミリ秒）。設計値・暫定 */
const HISTORY_MS = 3000
/** 設計値・暫定：伸びきりの区間の角度を、基準・ノイズの推定のために残す最大のコマ数 */
const TOP_ANGLES_MAX = 90
/** バーの高さで数えるとき、数えに必要な関節（肘は無くてもバーの高さは出せる） */
const BAR_JOINTS: Joint[] = ['shoulder', 'wrist']
/** 設計値・暫定：代わりの信号から擬似角度を出すときの、回帰に使う（信号, 主角度）の組の最小数と、相関の下限 */
const FALLBACK_MIN_PAIRS = 10
const FALLBACK_MIN_CORR = 0.8
/** 設計値・暫定：数えを続けたレップの最下点の前後このミリ秒以内に角度のコマ（補間を含む）が無ければ「回数のみ」 */
const FALLBACK_COVER_MS = 100
/** 設計値・暫定：奥側で代用するときの、手前−奥の角度の差を取る直近の長さ（ミリ秒） */
const SIDE_DIFF_MS = 500
/** 設計値・暫定：バーの高さの基準（伸びきりの値、画面の高さを 1 とした長さ）がこれ以下なら、基準が出せないとして数えない */
const BAR_REF_MIN = 0.02
/** バーの高さの擬似角度（180 × 高さ ÷ 伸びきりの値）。肘の角度と同じ尺度で、種目の top（bench 155°≒高さ 0.86、pulldown 130°≒0.72）をそのまま使える */
export function barDrive(h: number, ref: number): number {
  return 180 * Math.min(1.3, Math.max(-0.3, h / ref))
}
const MIN_MOTION = 30
const MAX_REP_MS = 8000
/** 設計値・暫定：heel-lift の基準に残す、伸びきりの区間のコマ数（30fps で約 1 秒） */
const TOP_FRAMES_MAX = 30
const CUE_MS = 2000
const SHORT_ROM_RATIO = 0.9
const ROM_DROP_RATIO = 0.85
const FAST_DOWN_SEC = 1.0
const LEAN_CUE = '胸を起こして'
/** bss：左右の足首の前後の差がこれ未満なら前脚を決めない（正規化座標） */
const FRONT_LEG_MARGIN = 0.05
/** 設計値・暫定：コマの間隔の目安（ミリ秒、30fps）。飛びの余裕を、欠けたコマ数で広げるのに使う */
const NOMINAL_FRAME_MS = 1000 / 30
/** 設計値・暫定：骨の長さの基準を出すのに必要な、実測のコマ数の下限（立位の長さ setRefLengths が無いときだけ。それまでの最初の数コマは外れ値を判定しない）と、先頭から取るコマ数（0.5 秒＝15 コマ。仕様 3.2）と、基準を出し直す間隔 */
const REF_MIN_FRAMES = 5
const REF_INITIAL_FRAMES = 15
const REF_UPDATE_EVERY = 15
/** 設計値・暫定：world の履歴の最大コマ数（超えたら古い方から捨てる）。judgeWorldTrust に使う */
const WORLD_BUF_MAX = 2400

/**
 * 最下点が推定のレップで減点しない v1 の崩れ（深さ・伸びきり）。analysis.ts の BASELINE_DEPTH_CODES（v2 の code）と対応する。
 * 設計値・暫定（仕様 3.7：最下点が推定のとき、浅さは確信度の上限を low にして減点しない）
 */
const DEPTH_ISSUES: readonly string[] = ['shallow', 'partial-bottom', 'partial-top']

/** 補正後のコマから、最小角度（同値なら最後のコマ）・主関節以外の角度の範囲・最下点の股関節と膝の y を出す */
function statsOf(frames: MeasureFrame[], main: string, fallbackT: number) {
  let minAngle = Infinity
  let minT = fallbackT
  let hipY: number | undefined
  let kneeY: number | undefined
  const ranges: Record<string, { min: number; max: number }> = {}
  for (const f of frames) {
    if (!f.visible || f.angle === undefined) continue
    if (f.angle <= minAngle) {
      minAngle = f.angle
      minT = f.t
      hipY = f.pts?.hip?.y
      kneeY = f.pts?.knee?.y
    }
    for (const name of Object.keys(f.angles ?? {})) {
      if (name === main) continue
      const v = (f.angles as Record<string, number>)[name]
      const r = ranges[name]
      if (!r) ranges[name] = { min: v, max: v }
      else {
        r.min = Math.min(r.min, v)
        r.max = Math.max(r.max, v)
      }
    }
  }
  return { minAngle, minT, hipY, kneeY, ranges }
}

/** 種目名から採点対応の種目キーを決める。対応していなければ undefined */
export function formKeyFor(ex: Exercise): FormExerciseKey | undefined {
  const n = ex.name
  if (n.includes('スクワット') && !n.includes('ブルガリアン') && !n.includes('スプリット')) return 'squat'
  if (n.includes('ベンチプレス') && !n.includes('ダンベル') && !n.includes('インクライン')) return 'bench'
  if (n.includes('カール') && !n.includes('レッグ')) return 'curl'
  if (n.includes('ルーマニアン') || n.includes('スティッフ')) return 'rdl'
  if (n.includes('ショルダープレス')) return 'ohp'
  if (n.includes('サイドレイズ') || n.includes('ラテラルレイズ')) return 'lateral'
  if (n.includes('ラットプルダウン')) return 'pulldown'
  if (n.includes('オーバーヘッドエクステンション')) return 'ohext'
  if (n.includes('ブルガリアン')) return 'bss'
  return undefined
}

/** 撮影のしかた（画面に出す説明） */
export function setupGuide(key: FormExerciseKey): string {
  switch (key) {
    case 'squat':
      return '真横から、頭から足先まで全身が入るように撮影してください。スマホは腰の高さに置くと正確です。'
    case 'bench':
      return 'ベンチの真横から、肩・肘・手首が入るように撮影してください。'
    case 'curl':
      return '真横から、肩・肘・手首・腰が入るように撮影してください。'
    case 'rdl':
      return '真横から、肩・腰・膝・足首が入るように撮影してください。上の位置（立った姿勢）から始めてください。'
    case 'ohp':
      return '真横から、肩・肘・手首・腰が入るように撮影してください。上の位置（腕を伸ばした姿勢）から始めてください。'
    case 'lateral':
      return '正面から、両肩・両腕・腰が入るように撮影してください。腕を下ろした姿勢から始めてください。'
    case 'pulldown':
      return '真横から、肩・肘・手首・腰が入るように撮影してください。上の位置（腕を伸ばした姿勢）から始めてください。'
    case 'ohext':
      return '真横から、肩・肘・手首が入るように撮影してください。上の位置（腕を伸ばした姿勢）から始めてください。'
    case 'bss':
      return '真横から、肩・腰・前脚の膝と足首が入るように撮影してください。カメラに近い側に前脚を置き、上の位置（立った姿勢）から始めてください。'
  }
}

interface ActiveRep {
  startT: number
  minAngle: number
  minT: number
  /** 開始前に伸びていた最大角度 */
  startMax: number
  ranges: Record<string, { min: number; max: number }>
  hipY?: number
  kneeY?: number
  /** レップ開始からのフレーム（見えなかったものも含む）。計測用 */
  frames: MeasureFrame[]
  /** 開始前に最も伸びていたフレーム */
  lead?: MeasureFrame
  /** 上の位置（top）を超えたあと、伸びきりに戻るのを待っている間の状態（angles はその間の主角度。TOP_REF の p80median 用） */
  post?: { crossT: number; peak: number; peakT: number; peakFrame: MeasureFrame; angles: number[] }
  /** レップ開始時点の直近の角度の履歴（開始の決め直し用。BOTTOM_FIT_MS > 0 のときだけ使う） */
  pre?: { t: number; a: number }[]
  /** 開始前の肘の角度の履歴（BAR_TEMPO_ELBOW のときだけ。バーの高さで数えるレップのテンポの決め直し用） */
  preElbow?: { t: number; a: number }[]
  /** 開始前の伸びきりの区間のコマ（heel-lift の基準。HEEL_HOLD_MS・HEEL_Z のとき measureRep に渡す） */
  topFrames?: MeasureFrame[]
  /** 代わりの信号（FALLBACK_COUNT）で数えたコマの数と、その擬似角度の最小（時刻つき） */
  fb?: { n: number; minA: number; minT: number }
}

const round = (v: number, digits: number): number => {
  const f = 10 ** digits
  return Math.round(v * f) / f
}

/** push の追加の入力（撮影条件の判定と、スマホの傾き） */
export interface PushOptions {
  /** このフレームの撮影条件の判定（placement.ts。直近 1 秒の中央値）。無ければ判定しない */
  placement?: PlacementLevel
  /**
   * 補正に使うスマホの傾き（度、画像上の向き。tilt.ts）。計測を始めた時点の値をセットのあいだ固定して渡す。
   * 分かっていれば常に、座標を −傾き 分回してから計測する。不明なら undefined（補正しない）。
   */
  tiltDeg?: number
}

/** 1セット分のフレームを順に受け取り、レップを数えて採点する */
export class RepTracker {
  readonly key: FormExerciseKey
  /** 可動域の基準（short-rom の判定用）。撮影条件が分かった時点で setBaseline で差し替える */
  baseline?: Baseline

  /** 角度ごとの直近フレームの生の値（中央値フィルタ用） */
  private recent: Record<string, number[]> = {}
  private side?: Side
  private armed = false
  private topPeak = 0
  private rep?: ActiveRep
  private prevAngle?: number
  private phase: Phase = 'idle'
  private reps: RepResult[] = []
  private firstRom?: number
  private lastCue?: { text: string; t: number }
  /** 伸びた状態（top）でいちばん角度が大きかったフレーム */
  private leadFrame?: MeasureFrame
  /** 今の伸びきりの区間（top より上にいる間）の主角度。TOP_REF の p80median と TOP_TOL_K のノイズの推定に使う */
  private topAngles: number[] = []
  /** 直近 HISTORY_MS 分の（時刻, 主角度）。レップ開始の時刻をさかのぼって決めるのに使う */
  private history: { t: number; a: number }[] = []
  /** 肘の角度の履歴（BAR_TEMPO_ELBOW のときだけ溜める） */
  private elbowHistory: { t: number; a: number }[] = []
  private stats: SetStats = { segA: [], segB: [], worldLen: [], firstVelocities: [] }
  /** 関節ごとに、直前に受け入れた位置（飛びの判定用）と、飛びと判定した連続回数 */
  private last: Partial<Record<Joint, { x: number; y: number; t: number }>> = {}
  private rejects: Partial<Record<Joint, number>> = {}
  /** 直前のコマが受け入れられなかった（主関節が欠けた）か。欠けのあとは中央値の窓を捨てる */
  private gap = false
  /** セットのこれまでの world（worldTrust の判定用） */
  private worldBuf: Pose[] = []
  /** 立位の骨の長さ（画面上。setRefLengths で渡す。無ければ最初の 0.5 秒の中央値） */
  private standingLens?: { a: number; b: number }
  private refCache?: { a: number; b: number }
  /** 試験的な 3D 角度（lift3d.ts）を記録するか。既定オフ。記録だけで採点には使わない */
  private lift3dOn = false
  /** 3D 角度に使う立位の骨の長さ（setRefLengths の値。外れ値の基準の取り直しでは消さない） */
  private lift3dLens?: { a: number; b: number }
  private refCacheN = 0
  /** 骨の長さの基準を出すための、実測のコマの体節長（画面上）。基準を取り直すときに捨てる（measure に渡す stats とは別） */
  private refSamples: { a: number[]; b: number[] } = { a: [], b: [] }
  /** 外れ値と判定されたコマが続いている数 */
  private flagStreak = 0

  /** 調整の対象の定数（tuning.ts。差し替えなければ既定値）。コンストラクタで 1 回だけ作る */
  private readonly T: FormTuning
  /** バーの高さで数えるか（BAR_COUNT かつ bench・pulldown） */
  private readonly barMode: boolean
  /** バーの高さの生の値の履歴と、伸びきりの値（基準）のキャッシュ */
  private barSamples: number[] = []
  private barRefCache?: number
  private barRefN = 0
  /** 代わりの信号と主角度の組（回帰用。種類ごと）と、手前−奥の主角度の差（奥側で代用するとき） */
  private altBuf = new Map<string, { t: number; s: number; a: number }[]>()
  private sideDiff: { t: number; d: number }[] = []
  /** 今の伸びきりの区間のコマ（最大 30）。heel-lift の基準に使う */
  private topFrames: MeasureFrame[] = []
  /** 伸びきりの許容角（度）。TOP_TOL_K があれば、伸びきりの区間の角度のノイズに比例させる（レップの開始のたびに tolFor で更新） */
  private tol: number

  constructor(key: FormExerciseKey, baseline?: Baseline, tuning?: Partial<FormTuning>) {
    this.key = key
    this.baseline = baseline
    this.T = resolveTuning(tuning)
    this.tol = this.T.TOP_TOLERANCE
    this.barMode = this.T.BAR_COUNT && isBarKey(key)
  }

  /**
   * 立位の骨の長さ（画面上。StandingSnapshot の segA・segB）を渡す。外れ値（骨より長すぎる・飛び）の判定の基準になる。
   * 渡さない（動画ファイルなど）ときは、最初の 0.5 秒の実測の中央値を使う。セットをまたいで残る（reset では消えない）
   */
  setRefLengths(segA?: number, segB?: number): void {
    this.standingLens = segA && segB ? { a: segA, b: segB } : undefined
    this.lift3dLens = this.standingLens
    this.refCache = undefined
  }

  /** 試験的な 3D 角度を RepMetrics.angle3dBottom に記録するか（設定 AppData.form3d。既定オフ。オフなら計算しない） */
  setLift3d(on: boolean): void {
    this.lift3dOn = on
  }

  /** 基準を差し替える（待機中の立位から撮影条件が分かり、基準と合うか決まったあとに呼ぶ） */
  setBaseline(baseline?: Baseline): void {
    this.baseline = baseline
  }

  /**
   * timeMs は単調増加するミリ秒（performance.now() など）。
   * world は worldLandmarks（メートル。あれば撮影角度と速度の換算に使う。無くても動く）。
   */
  push(rawPose: Pose | undefined, timeMs: number, world?: Pose, opts: PushOptions = {}): FrameResult {
    const cfg = CONFIG[this.key]
    const joints = cfg.joints
    // 傾きが分かっていれば、鉛直を基準にする計測（体幹・すねの前傾など）の前に座標を補正する（角度・長さは変わらない）
    const pose = rawPose && needsTiltCorrection(opts.tiltDeg) ? correctTilt(rawPose, opts.tiltDeg) : rawPose
    if (!pose) {
      const src: Partial<Record<Joint, JointSource>> = {}
      for (const j of joints) src[j] = 'missing'
      this.gap = true
      this.rep?.frames.push({ t: timeMs, visible: false, src })
      this.confirmPostOnTimeout(timeMs)
      return this.result(false, {}, timeMs)
    }
    if (world) {
      this.worldBuf.push(world)
      if (this.worldBuf.length > WORLD_BUF_MAX) this.worldBuf.splice(0, WORLD_BUF_MAX / 4)
    }
    // 関節ごとに「見えている（measured）」かを決める。1点が見えないだけでコマ全体は捨てない（短い欠けはレップの終わりに補う。fill.ts）
    const side = this.chooseSide(pose, joints)
    const pts: Partial<Record<Joint, Landmark>> = {}
    const src: Partial<Record<Joint, JointSource>> = {}
    for (const j of joints) {
      const lm = pose[SIDE_INDEX[side][j]]
      if (lm && (lm.visibility ?? 0) >= this.T.MIN_VISIBILITY) {
        pts[j] = lm
        src[j] = 'measured'
      } else src[j] = 'missing'
    }
    if (this.flagOutliers(pts, src, timeMs)) {
      if (++this.flagStreak >= this.T.OUTLIER_STREAK_RESET) this.resetRef()
    } else this.flagStreak = 0
    // 回数を数えるのは、主関節の 3 点が揃っているコマだけ（それ以外のコマは、レップの終わりの補正のために残す）。次の場合は数えを続ける：
    //  - BAR_COUNT（bench・pulldown）：数える信号はバーの高さ。肩と手首が見えれば数える（肘は無くてもよい）
    //  - MIRROR_LIVE：手前の主関節が見えず、奥側の主関節が見えるコマ（直前の手前−奥の差を足して角度を合わせる）
    //  - FALLBACK_COUNT：主関節が見えないコマ（代わりの信号から擬似角度を出して、レップの進み具合だけを追う。角度としては使わない）
    const barA = this.barMode ? this.barPseudo(pts, src) : undefined
    let mainOk = this.barMode ? barA !== undefined : MAIN_JOINTS[this.key].every(j => src[j] === 'measured')
    let angleOffset = 0
    if (!mainOk && !this.barMode && this.T.MIRROR_LIVE && MIRROR_KEYS.includes(this.key)) {
      const farIdx = SIDE_INDEX[side === 'left' ? 'right' : 'left']
      const mj = MAIN_JOINTS[this.key]
      const off = this.sideDiffMedian()
      if (off !== undefined && mj.every(j => (pose[farIdx[j]]?.visibility ?? 0) >= this.T.MIN_VISIBILITY)) {
        for (const j of mj) { pts[j] = pose[farIdx[j]]; src[j] = 'mirrored' }
        mainOk = true
        angleOffset = off
      }
    }
    const fb = !mainOk && this.T.FALLBACK_COUNT && !this.barMode ? this.fallbackAngle(pts, timeMs) : undefined
    if (!mainOk && fb === undefined) {
      this.gap = true
      this.rep?.frames.push({ t: timeMs, visible: false, side, pose, world, pts, src, placement: opts.placement })
      this.confirmPostOnTimeout(timeMs)
      return this.result(false, {}, timeMs)
    }
    const isFb = !mainOk
    let angles: Record<string, number> = {}
    let a: number
    let frame: MeasureFrame
    if (isFb) {
      // 代わりの信号で数えるコマ：角度は出さない（visible=false）。次の実測のコマは、中央値の窓を捨てて始める
      a = fb as number
      this.gap = true
      frame = { t: timeMs, visible: false, side, pose, world, pts, src, placement: opts.placement, fb: a }
    } else {
      const prevSide = this.side
      this.side = side
      // 使う側が変わったら別の関節の角度なので、中央値の窓を捨てる。欠けのあとも、古い値が混ざらないよう捨てる
      if ((prevSide && prevSide !== side) || this.gap) this.recent = {}
      this.gap = false

      const full = cfg.joints.every(j => src[j] === 'measured')
      const mainMeasured = MAIN_JOINTS[this.key].every(j => src[j] === 'measured' || src[j] === 'mirrored')
      const raw: Record<string, number> = mainMeasured
        ? (full
          ? computeAngles(this.key, pts as Record<Joint, Landmark>, pose)
          : { [cfg.main]: computeMainAngle(this.key, pts) as number })
        : {}
      if (angleOffset !== 0 && raw[cfg.main] !== undefined) raw[cfg.main] += angleOffset
      for (const name of Object.keys(raw)) {
        const win = [...(this.recent[name] ?? []), raw[name]].slice(-this.T.MEDIAN_WINDOW)
        this.recent[name] = win
        angles[name] = median(win) as number
      }
      if (this.barMode) {
        const win = [...(this.recent.bar ?? []), barA as number].slice(-this.T.MEDIAN_WINDOW)
        this.recent.bar = win
        angles.bar = median(win) as number
        a = angles.bar
      } else a = angles[cfg.main]
      this.recordSideAndAlt(pose, side, pts, src, raw[cfg.main], timeMs, angleOffset !== 0)
      frame = makeFrame(this.key, { t: timeMs, side, pts, pose, world, angle: a, angles, placement: opts.placement, src })
      if (frame.segA !== undefined && frame.segB !== undefined) {
        this.stats.segA.push(frame.segA)
        this.stats.segB.push(frame.segB)
        this.refSamples.a.push(frame.segA)
        this.refSamples.b.push(frame.segB)
      }
      if (frame.worldLen !== undefined) this.stats.worldLen.push(frame.worldLen)
      this.history.push({ t: timeMs, a })
      while (this.history.length > 1 && timeMs - this.history[0].t > HISTORY_MS) this.history.shift()
      if (this.barMode && this.T.BAR_TEMPO_ELBOW && angles.elbow !== undefined) {
        this.elbowHistory.push({ t: timeMs, a: angles.elbow })
        while (this.elbowHistory.length > 1 && timeMs - this.elbowHistory[0].t > HISTORY_MS) this.elbowHistory.shift()
      }
    }
    let liveCue: string | undefined

    if (!this.rep) {
      if (a > cfg.top) {
        if (!isFb) {
          if (!this.armed || a > this.topPeak) this.leadFrame = frame
          this.topPeak = this.armed ? Math.max(this.topPeak, a) : a
          if (!this.armed) { this.topAngles = []; this.topFrames = [] }
          this.topAngles.push(a)
          if (this.topAngles.length > TOP_ANGLES_MAX) this.topAngles.shift()
          this.topFrames.push(frame)
          if (this.topFrames.length > TOP_FRAMES_MAX) this.topFrames.shift()
          this.armed = true
        }
        this.phase = 'top'
      } else if (this.armed && a < cfg.top - this.T.START_DROP) {
        // 時間の計測は、伸びきり（伸びきりの基準 − 許容角 以上）だった最後のフレームから始める
        const ref = this.topRef()
        this.tol = this.tolFor()
        this.rep = {
          startT: this.lookbackStart(ref - this.tol, timeMs), minAngle: Infinity, minT: timeMs, startMax: ref, ranges: {},
          frames: [], lead: this.leadFrame, ...(this.T.BOTTOM_FIT_MS > 0 ? { pre: this.history.map(h => ({ ...h })) } : {}),
          ...(this.barMode && this.T.BAR_TEMPO_ELBOW ? { preElbow: this.elbowHistory.map(h => ({ ...h })) } : {}),
          ...(this.T.HEEL_HOLD_MS > 0 || this.T.HEEL_Z > 0 ? { topFrames: [...this.topFrames] } : {}),
        }
        this.prevAngle = a
        this.updateRep(this.rep, angles, a, timeMs, pts, frame)
        this.phase = 'down'
      } else {
        this.phase = this.armed ? 'top' : 'idle'
      }
    } else {
      const rep = this.rep
      if (timeMs - rep.startT >= MAX_REP_MS) {
        // 8秒以上戻らない：レップにしない
        this.rep = undefined
        this.armed = false
        this.phase = 'idle'
      } else {
        this.updateRep(rep, angles, a, timeMs, pts, frame)
        if (rep.post) {
          rep.post.angles.push(a)
          if (a > rep.post.peak) rep.post = { ...rep.post, peak: a, peakT: timeMs, peakFrame: frame }
        } else if (a > cfg.top) {
          rep.post = { crossT: timeMs, peak: a, peakT: timeMs, peakFrame: frame, angles: [a] }
        }
        const post = rep.post
        if (post) {
          // 伸びきり（topPeak − TOP_TOLERANCE）に戻った時点を終点にする。戻らないまま
          // 折り返す・時間切れのときは、最も伸びた時点を終点にする
          const reached = a >= rep.startMax - this.tol
          const turned = a < post.peak - this.tol
          const timeout = timeMs - post.crossT >= this.T.POST_WAIT_MS
          if (reached || turned || timeout) {
            this.completeRep(rep, reached ? timeMs : post.peakT, timeMs)
          } else {
            this.phase = 'top'
          }
        } else {
          const prev = this.prevAngle ?? a
          if (a > rep.minAngle + 3) this.phase = 'up'
          else if (prev - a > 0.5) this.phase = 'down'
          else this.phase = 'bottom'
        }
      }
      this.prevAngle = a
    }

    if (this.key === 'squat' && this.rep && (angles.torso ?? 0) > 55) liveCue = LEAN_CUE
    return this.result(!isFb, angles, timeMs, liveCue)
  }

  /**
   * 計測を終えるときに呼ぶ。伸びきりに戻るのを待っている最中のレップがあれば、最も伸びた時点を終点に確定する。
   * 返す値は push と同じ形（直近の状態）。
   */
  flush(): RepResult[] {
    const rep = this.rep
    if (rep?.post) this.completeRep(rep, rep.post.peakT, rep.post.peakT)
    return [...this.reps]
  }

  /** 伸びきり待ちのまま、見えないコマ（姿勢なし・主関節が欠け）が続いても、時間切れで最も伸びた時点を終点に確定する */
  private confirmPostOnTimeout(timeMs: number) {
    const rep = this.rep
    if (rep?.post && timeMs - rep.post.crossT >= this.T.POST_WAIT_MS) this.completeRep(rep, rep.post.peakT, timeMs)
  }

  /** 上の位置を超えたレップを確定する。endT は時間計測の終点、nowT は確定した時刻（cue の表示開始） */
  private completeRep(rep: ActiveRep, endT: number, nowT: number) {
    const post = rep.post
    if (!post) return
    this.finishRep(rep, post.peak, endT, nowT)
    this.rep = undefined
    this.topPeak = post.peak
    this.topAngles = post.angles.slice(-TOP_ANGLES_MAX)
    this.topFrames = []
    // 代わりの信号のコマ（角度の無いコマ）は、次のレップの「開始前の伸びきりのコマ」には使わない
    if (post.peakFrame.fb === undefined) this.leadFrame = post.peakFrame
    this.phase = 'top'
  }

  /** 伸びきりの基準：'max'＝区間の最大値（topPeak。今まで）／'p80median'＝区間の角度の上位 20% の中央値 */
  private topRef(): number {
    if (this.T.TOP_REF === 'p80median') return p80median(this.topAngles) ?? this.topPeak
    return this.topPeak
  }

  /** 伸びきりの許容角：max(TOP_TOLERANCE, TOP_TOL_K × 伸びきりの区間の角度のノイズ SD)。K=0 かコマが足りなければ TOP_TOLERANCE */
  private tolFor(): number {
    if (this.T.TOP_TOL_K <= 0) return this.T.TOP_TOLERANCE
    const sd = noiseSd(this.topAngles)
    return sd === undefined ? this.T.TOP_TOLERANCE : Math.max(this.T.TOP_TOLERANCE, this.T.TOP_TOL_K * sd)
  }

  /** 履歴をさかのぼり、角度が target 以上だった最後のフレームの時刻を返す。無ければ履歴の最古の時刻 */
  private lookbackStart(target: number, fallbackT: number): number {
    for (let i = this.history.length - 1; i >= 0; i--) {
      if (this.history[i].a >= target) return this.history[i].t
    }
    return this.history[0]?.t ?? fallbackT
  }

  reset(): void {
    this.history = []
    this.elbowHistory = []
    this.recent = {}
    this.side = undefined
    this.armed = false
    this.topPeak = 0
    this.topAngles = []
    this.tol = this.T.TOP_TOLERANCE
    this.rep = undefined
    this.prevAngle = undefined
    this.phase = 'idle'
    this.reps = []
    this.firstRom = undefined
    this.lastCue = undefined
    this.leadFrame = undefined
    this.stats = { segA: [], segB: [], worldLen: [], firstVelocities: [] }
    this.last = {}
    this.rejects = {}
    this.gap = false
    this.worldBuf = []
    this.refCache = undefined
    this.refCacheN = 0
    this.refSamples = { a: [], b: [] }
    this.flagStreak = 0
    this.barSamples = []
    this.barRefCache = undefined
    this.barRefN = 0
    this.altBuf = new Map()
    this.sideDiff = []
    this.topFrames = []
  }


  // ---- バーの高さで数える（BAR_COUNT：bench・pulldown） ----

  /** バーの高さの基準（伸びきりの値）。最初の 15 コマの中央値と、これまでの上位 10% の中央値の大きい方。コマが足りなければ undefined */
  private barRef(): number | undefined {
    const n = this.barSamples.length
    if (n < 3) return undefined
    if (this.barRefCache === undefined || n < REF_INITIAL_FRAMES || n - this.barRefN >= REF_UPDATE_EVERY) {
      const init = median(this.barSamples.slice(0, REF_INITIAL_FRAMES)) as number
      const top = [...this.barSamples].sort((x, y) => y - x).slice(0, Math.max(1, Math.ceil(n * 0.1)))
      this.barRefCache = Math.max(init, median(top) as number)
      this.barRefN = n
    }
    return this.barRefCache > BAR_REF_MIN ? this.barRefCache : undefined
  }

  /** バーの高さの擬似角度（180 × 高さ ÷ 伸びきりの値）。肩・手首が実測でない・基準が出せないときは undefined。高さを履歴に残す */
  private barPseudo(pts: Partial<Record<Joint, Landmark>>, src: Partial<Record<Joint, JointSource>>): number | undefined {
    if (BAR_JOINTS.some(j => src[j] !== 'measured')) return undefined
    const h = barHeightRaw(pts)
    if (h === undefined || !Number.isFinite(h)) return undefined
    this.barSamples.push(h)
    const ref = this.barRef()
    return ref === undefined ? undefined : barDrive(h, ref)
  }

  // ---- 奥側での代用・代わりの信号で数える（MIRROR_LIVE・FALLBACK_COUNT） ----

  /** 手前−奥の主角度の差の中央値（両方見えていた直近 SIDE_DIFF_MS の分）。無ければ undefined */
  private sideDiffMedian(): number | undefined {
    return this.sideDiff.length ? (median(this.sideDiff.map(x => x.d)) as number) : undefined
  }

  /** 代わりの信号：種目ごとに、主関節が隠れても見えやすい量（腰の高さ・体幹の傾き・バーの高さ。手首が隠れるときは肘の高さ）。無ければ undefined */
  private altOf(pts: Partial<Record<Joint, Landmark>>): { kind: string; v: number } | undefined {
    const { shoulder, elbow, wrist, hip } = pts
    switch (this.key) {
      case 'squat': case 'bss':
        return hip ? { kind: 'hipY', v: hip.y } : undefined
      case 'rdl':
        return hip && shoulder ? { kind: 'trunk', v: tiltFromVertical(hip, shoulder) } : undefined
      case 'ohp': case 'bench': case 'pulldown':
        if (shoulder && wrist) return { kind: 'barH', v: shoulder.y - wrist.y }
        if (shoulder && elbow) return { kind: 'elbowH', v: shoulder.y - elbow.y }
        return undefined
      default:
        return undefined // curl・lateral・ohext はプレートの隠れが無い
    }
  }

  /** 角度が出せたコマで、奥側との差と、代わりの信号と主角度の組を溜める（MIRROR_LIVE・FALLBACK_COUNT がオンのときだけ） */
  private recordSideAndAlt(
    pose: Pose, side: Side, pts: Partial<Record<Joint, Landmark>>, src: Partial<Record<Joint, JointSource>>,
    rawMain: number | undefined, t: number, mirrored: boolean,
  ) {
    if (rawMain === undefined || mirrored) return
    if (this.T.MIRROR_LIVE && MIRROR_KEYS.includes(this.key)) {
      const farIdx = SIDE_INDEX[side === 'left' ? 'right' : 'left']
      const far: Partial<Record<Joint, Landmark>> = {}
      for (const j of MAIN_JOINTS[this.key]) {
        const lm = pose[farIdx[j]]
        if (lm && (lm.visibility ?? 0) >= this.T.MIN_VISIBILITY) far[j] = lm
      }
      const fa = MAIN_JOINTS[this.key].every(j => !!far[j]) ? computeMainAngle(this.key, far) : undefined
      if (fa !== undefined && MAIN_JOINTS[this.key].every(j => src[j] === 'measured')) {
        this.sideDiff.push({ t, d: rawMain - fa })
        while (this.sideDiff.length > 1 && t - this.sideDiff[0].t > SIDE_DIFF_MS) this.sideDiff.shift()
      }
    }
    if (this.T.FALLBACK_COUNT) {
      const alt = this.altOf(pts)
      if (alt) {
        const buf = this.altBuf.get(alt.kind) ?? []
        buf.push({ t, s: alt.v, a: rawMain })
        while (buf.length > 1 && t - buf[0].t > HISTORY_MS) buf.shift()
        this.altBuf.set(alt.kind, buf)
      }
    }
  }

  /** 主関節が使えないコマの擬似角度：代わりの信号と主角度の直近の組から直線を当てはめて出す。当てはめが信用できなければ undefined */
  private fallbackAngle(pts: Partial<Record<Joint, Landmark>>, t: number): number | undefined {
    const alt = this.altOf(pts)
    if (!alt) return undefined
    const buf = (this.altBuf.get(alt.kind) ?? []).filter(x => t - x.t <= HISTORY_MS * 2)
    if (buf.length < FALLBACK_MIN_PAIRS) return undefined
    const n = buf.length
    const ms = buf.reduce((x, y) => x + y.s, 0) / n
    const ma = buf.reduce((x, y) => x + y.a, 0) / n
    let sxx = 0
    let sxy = 0
    let syy = 0
    for (const x of buf) { sxx += (x.s - ms) ** 2; sxy += (x.s - ms) * (x.a - ma); syy += (x.a - ma) ** 2 }
    if (sxx < 1e-9 || syy < 1e-9) return undefined
    if (Math.abs(sxy) / Math.sqrt(sxx * syy) < FALLBACK_MIN_CORR) return undefined
    const beta = sxy / sxx
    return Math.min(180, Math.max(10, ma + beta * (alt.v - ms)))
  }

  /** 左右のうち見えている側（visibility の平均が高い方。直前の側と近いときは直前の側）を選ぶ。bss は前脚を優先する */
  private chooseSide(pose: Pose, joints: Joint[]): Side {
    if (this.key === 'bss') {
      const front = this.pickFrontLeg(pose, joints)
      if (front) return front
    }
    const meanVis = (side: Side) => {
      let sum = 0
      for (const j of joints) sum += pose[SIDE_INDEX[side][j]]?.visibility ?? 0
      return sum / joints.length
    }
    const l = meanVis('left')
    const r = meanVis('right')
    if (this.side && Math.abs(l - r) < SIDE_SWITCH_MARGIN) return this.side
    return r > l ? 'right' : 'left'
  }

  /**
   * 骨の長さの基準（画面上の太もも／上腕、すね／前腕）。立位の長さ（setRefLengths）か最初の 0.5 秒の実測の中央値と、
   * セットのこれまでの実測の中央値の大きい方（撮影の向きで短く見えても、立位の長さを下回らないようにするため）。
   * 実測のコマが REF_MIN_FRAMES 未満で立位の長さも無ければ undefined（外れ値の判定をしない）。
   */
  private refLens(): { a: number; b: number } | undefined {
    const n = this.refSamples.a.length
    if (!this.standingLens && n < REF_MIN_FRAMES) return undefined
    // 最初の 15 コマのあいだは毎コマ出し直す（先頭が飛んでいても、早く直る）。そのあとは 15 コマごと
    if (!this.refCache || n < REF_INITIAL_FRAMES || n - this.refCacheN >= REF_UPDATE_EVERY) {
      const initial = this.standingLens ?? {
        a: median(this.refSamples.a.slice(0, REF_INITIAL_FRAMES)) as number,
        b: median(this.refSamples.b.slice(0, REF_INITIAL_FRAMES)) as number,
      }
      this.refCache = {
        a: Math.max(initial.a, median(this.refSamples.a) ?? 0),
        b: Math.max(initial.b, median(this.refSamples.b) ?? 0),
      }
      this.refCacheN = n
    }
    return this.refCache
  }

  /** 外れ値の判定の基準（直前の位置・骨の長さ・立位の長さ）を捨てて、次のコマから取り直す */
  private resetRef() {
    this.last = {}
    this.rejects = {}
    this.refCache = undefined
    this.refCacheN = 0
    this.refSamples = { a: [], b: [] }
    this.standingLens = undefined
    this.flagStreak = 0
  }

  /**
   * 外れ値（あり得ない位置）の関節を欠け（missing）にする。設計値・暫定（論文の値ではない。仕様 3.2）。
   * 1. 飛び：直前に受け入れた位置から骨の長さの SPIKE_RATIO 倍を超えて動いた（欠けたコマ数だけ余裕を足す）。連続 SPIKE_RESYNC 回で受け入れ直す。
   * 2. 骨が長すぎる：画面上の骨の長さが基準の 1.15 倍を超える（投影は骨の長さを超えない）。両端のうち visibility が低い方、同じなら他の長すぎる骨と共有する関節、それも無ければ両端。
   * 3. 可動域の外：主関節の角度が膝 25° 未満・肘 20° 未満。どの点が原因か分からないので主関節の 3 点すべて。
   * 骨の長さの基準が無い間は 1・2 をしない。受け入れた関節の位置を this.last に残す。
   */
  private flagOutliers(pts: Partial<Record<Joint, Landmark>>, src: Partial<Record<Joint, JointSource>>, t: number): boolean {
    const cfg = CONFIG[this.key]
    let flagged = false
    const drop = (j: Joint) => {
      delete pts[j]
      src[j] = 'missing'
      flagged = true
    }
    const ref = this.refLens()
    if (ref) {
      const lim = this.T.SPIKE_RATIO * Math.min(ref.a, ref.b)
      for (const j of cfg.joints) {
        const p = pts[j]
        const last = this.last[j]
        if (!p || !last) continue
        const frames = Math.max(1, (t - last.t) / NOMINAL_FRAME_MS)
        if (Math.hypot(p.x - last.x, p.y - last.y) > lim * frames) {
          const n = (this.rejects[j] ?? 0) + 1
          if (n < this.T.SPIKE_RESYNC) { this.rejects[j] = n; drop(j) } else this.rejects[j] = 0
        } else this.rejects[j] = 0
      }
      // 骨が長すぎる
      const bones: [Joint, Joint, number][] = isLegKey(this.key)
        ? [['hip', 'knee', ref.a], ['knee', 'ankle', ref.b]]
        : [['shoulder', 'elbow', ref.a], ['elbow', 'wrist', ref.b]]
      const flagged = bones.filter(([u, v, L]) => {
        const pu = pts[u]
        const pv = pts[v]
        return cfg.joints.includes(u) && cfg.joints.includes(v) && !!pu && !!pv && isOutlierLength(Math.hypot(pu.x - pv.x, pu.y - pv.y), L, this.T.OUTLIER_LENGTH_RATIO)
      })
      const shared = (j: Joint) => flagged.filter(([u, v]) => u === j || v === j).length > 1
      for (const [u, v] of flagged) {
        const vu = pts[u]?.visibility ?? 0
        const vv = pts[v]?.visibility ?? 0
        if (Math.abs(vu - vv) >= 0.05) drop(vu < vv ? u : v)
        else if (shared(u)) drop(u)
        else if (shared(v)) drop(v)
        else { drop(u); drop(v) }
      }
    }
    // 可動域の外
    const main = MAIN_JOINTS[this.key]
    if ((cfg.main === 'knee' || cfg.main === 'elbow') && main.every(j => src[j] === 'measured')) {
      const ang = computeMainAngle(this.key, pts)
      if (ang !== undefined && isAngleOutOfRange(cfg.main, ang)) for (const j of main) drop(j)
    }
    for (const j of cfg.joints) {
      const p = pts[j]
      if (p) this.last[j] = { x: p.x, y: p.y, t }
    }
    return flagged
  }

  /**
   * bss：足首が前にある方の脚を前脚とする（体の向きは鼻と両肩の中点の位置関係）。
   * 向きが分からない、または片側しか見えていないときは undefined（通常の visibility の高い方に任せる）。
   */
  private pickFrontLeg(pose: Pose, joints: Joint[]): Side | undefined {
    const seen = (side: Side) =>
      joints.every(j => (pose[SIDE_INDEX[side][j]]?.visibility ?? 0) >= this.T.MIN_VISIBILITY)
    if (!seen('left') || !seen('right')) return undefined
    const nose = pose[LM.nose]
    const ls = pose[LM.leftShoulder]
    const rs = pose[LM.rightShoulder]
    if (!nose || (nose.visibility ?? 0) < this.T.MIN_VISIBILITY || !ls || !rs) return undefined
    const dx = nose.x - (ls.x + rs.x) / 2
    if (Math.abs(dx) < 1e-6) return undefined
    const facing = dx > 0 ? 1 : -1
    const la = pose[SIDE_INDEX.left.ankle].x * facing
    const ra = pose[SIDE_INDEX.right.ankle].x * facing
    if (Math.abs(la - ra) < FRONT_LEG_MARGIN) return undefined
    return la > ra ? 'left' : 'right'
  }

  private updateRep(
    rep: ActiveRep, angles: Record<string, number>, a: number, t: number, pts: Partial<Record<Joint, Landmark>>, frame: MeasureFrame,
  ) {
    rep.frames.push(frame)
    if (frame.fb !== undefined) {
      const fbs = rep.fb ?? (rep.fb = { n: 0, minA: Infinity, minT: t })
      fbs.n++
      if (a <= fbs.minA) { fbs.minA = a; fbs.minT = t }
    }
    // 同じ値が続くとき（底で止まったとき）は最後のフレームを最下点にする（止まっている間を「上げる動作」に数えない）
    if (a <= rep.minAngle) {
      rep.minAngle = a
      rep.minT = t
      rep.hipY = pts.hip?.y
      rep.kneeY = pts.knee?.y
    }
    for (const name of Object.keys(angles)) {
      if (name === CONFIG[this.key].main) continue
      const v = angles[name]
      const r = rep.ranges[name]
      if (!r) rep.ranges[name] = { min: v, max: v }
      else {
        r.min = Math.min(r.min, v)
        r.max = Math.max(r.max, v)
      }
    }
  }

  /** endAngle は伸びきり側の最大角度、endT は時間計測の終点、t は確定した時刻 */
  private finishRep(rep: ActiveRep, endAngle: number, endT: number, t: number) {
    const cfg = CONFIG[this.key]
    // 見えなかった関節の補正（短い欠けの補間・奥側での代用。fill.ts）。レップが終わってから計測するので、前後のコマが使える
    // バーの高さで数えるレップ（bench・pulldown）は、補正したコマの擬似角度もバーの高さから出し直す
    const bref = this.barMode ? this.barRef() : undefined
    const frames = refineRep(this.key, rep.frames, {
      lens: this.refLens(), tuning: this.T,
      ...(this.barMode && bref !== undefined ? { mainJoints: BAR_JOINTS, drive: (p: Partial<Record<Joint, Landmark>>) => { const h = barHeightRaw(p); return h === undefined ? undefined : barDrive(h, bref) } } : {}),
    })
    // 最小角度・可動域外の角度の範囲・最下点の位置は、補正後のコマから出し直す（欠けが最下点にかかると、捨てたままでは浅く出る）
    const fin = statsOf(frames, cfg.main, rep.minT)
    // 代わりの信号（FALLBACK_COUNT）で数えたレップ：最下点の近くに角度のコマ（補間を含む）が無ければ「回数のみ」にする
    if (rep.fb && rep.fb.n > 0) {
      const covered = frames.some(f => f.visible && f.angle !== undefined && Math.abs(f.t - (rep.fb as NonNullable<ActiveRep['fb']>).minT) <= FALLBACK_COVER_MS)
      const moved = fin.minAngle <= cfg.top - MIN_MOTION
      if (!covered || !moved) {
        if (cfg.top - Math.min(rep.fb.minA, fin.minAngle) < MIN_MOTION) return // ほとんど動いていない
        this.reps.push({
          index: this.reps.length + 1, score: 0, romDeg: 0, eccentricSec: 0, concentricSec: 0, minAngle: 0, maxAngle: 0, issues: [],
          bottomT: rep.fb.minT / 1000, startT: rep.startT / 1000, countOnly: true,
        })
        return
      }
    }
    if (fin.minAngle > cfg.top - MIN_MOTION) return // ほとんど動いていない

    // 確定後の決め直し（BOTTOM_FIT_MS > 0 のとき）：最下点は谷の近くの放物線の頂点、開始・終了は整えた系列で伸びきりに戻った点
    let fitAngle: number | undefined
    if (this.T.BOTTOM_FIT_MS > 0) {
      const series = frames.filter(f => f.visible && f.angle !== undefined).map(f => ({ t: f.t, a: f.angle as number }))
      const fit = fitBottom(series, fin.minT, this.T.BOTTOM_FIT_MS)
      if (fit) {
        fin.minAngle = fit.angle
        fin.minT = fit.t
        fitAngle = fit.angle
      }
      const full = [...(rep.pre ?? []).filter(p => !series.length || p.t < series[0].t), ...series]
      const bounds = reboundBounds(full, fin.minT, rep.startMax, this.tol)
      if (bounds.startT !== undefined) rep.startT = bounds.startT
      if (bounds.endT !== undefined && bounds.endT > fin.minT) endT = bounds.endT
    }

    // バーの高さで数えたレップのテンポ（BAR_TEMPO_ELBOW）：数え・最下点はバーのまま、開始・終了だけ肘の 2D 角度の系列で伸びきりに戻った点に決め直す。
    // バーの高さは伸びきり付近で肘の角度に対して変化が小さく（余弦の関係）、戻った時刻がずれるため
    if (this.barMode && this.T.BAR_TEMPO_ELBOW) {
      const el = frames.filter(f => f.visible && f.angles?.elbow !== undefined).map(f => ({ t: f.t, a: f.angles?.elbow as number }))
      if (el.length >= 3) {
        const full = [...(rep.preElbow ?? []).filter(p => p.t < el[0].t), ...el]
        const ref = Math.max(...full.map(p => p.a), rep.lead?.angles?.elbow ?? -Infinity)
        const bounds = reboundBounds(full, fin.minT, ref, this.tol)
        if (bounds.startT !== undefined) rep.startT = bounds.startT
        if (bounds.endT !== undefined && bounds.endT > fin.minT) endT = bounds.endT
      }
    }

    // バーの高さで数えたレップ：minAngle・maxAngle は肘の 2D の角度（記録用。画面には出さない）。肘が見えなかったレップは「回数のみ」
    let maxAngle = Math.max(rep.startMax, endAngle)
    let minReported = fin.minAngle
    if (this.barMode) {
      const elbows = frames.filter(f => f.visible).map(f => f.angles?.elbow).filter((v): v is number => v !== undefined)
      if (elbows.length === 0) {
        this.reps.push({
          index: this.reps.length + 1, score: 0, romDeg: 0, eccentricSec: 0, concentricSec: 0, minAngle: 0, maxAngle: 0, issues: [],
          bottomT: fin.minT / 1000, startT: rep.startT / 1000, countOnly: true,
        })
        return
      }
      minReported = Math.min(...elbows)
      maxAngle = Math.max(...elbows, rep.lead?.angles?.elbow ?? -Infinity)
    }
    const romDeg = maxAngle - minReported
    const first = (fin.minT - rep.startT) / 1000
    // 時間は、伸びきり（topPeak − TOP_TOLERANCE）から最下点まで、最下点から伸びきりまで
    const second = (endT - fin.minT) / 1000
    const eccentricSec = round(cfg.eccentricFirst ? first : second, 2)
    const concentricSec = round(cfg.eccentricFirst ? second : first, 2)

    // 計測を先にする：撮影条件が悪いレップ（placementOk=false）は、減点・崩れの判定・基準づくりから外す
    // world は、セットのこれまでの履歴から信用できるかを判定する（信用できなければ φ は 2D の比、速度はメートルに換算しない）
    const worldTrust = this.worldBuf.length > 0
      ? judgeWorldTrust(this.key, this.worldBuf.map(w => ({ world: w })), { side: this.side }).trust
      : undefined
    const meas = measureRep(
      this.key, frames, { startT: rep.startT, minT: fin.minT, endT, ...(fitAngle !== undefined ? { bottomAngle: fitAngle } : {}) }, this.stats, rep.lead,
      { worldTrust, lift3d: this.lift3dOn ? this.lift3dLens : undefined, tuning: this.T, topFrames: rep.topFrames },
    )
    const excluded = meas.metrics.placementOk === false
    // 最下点が推定（欠けを補った・代用した・埋められなかった）のレップは、深さを断定できないので、深さ・可動域に関わる減点をしない
    const bottomEstimated = meas.metrics.bottomEstimated === true

    const stats: RepStats = {
      minAngle: minReported, maxAngle, ranges: fin.ranges, hipY: fin.hipY, kneeY: fin.kneeY,
    }
    // バーの高さで数えた bench は、「浅い」の一般のしきい値（肘 100°）を使わない（自分の基準からの低下だけで判定する。analysis.ts）
    const issues: Issue[] = excluded ? [] : formIssues(this.key, stats)
      .filter(i => !(bottomEstimated && DEPTH_ISSUES.includes(i.code)) && !(this.barMode && this.key === 'bench' && i.code === 'shallow'))

    let romPct: number | undefined
    if (!excluded && !bottomEstimated && this.baseline && this.baseline.romDeg > 0) {
      romPct = round(romDeg / this.baseline.romDeg, 2)
      if (romPct < SHORT_ROM_RATIO) {
        const n = Math.round((1 - romPct) * 100)
        issues.push(makeIssue('short-rom', `いつもより可動域が${n}%狭い`, '基準動画と同じ深さ・伸びまで動かしましょう', 20))
      }
    }
    if (!excluded) {
      if (!bottomEstimated) {
        // バーの高さで数えたレップは、肘の 2D の可動域（真横から外れると小さく出る）でなく、バーの移動量（0〜1 × 180）で比べる
        const romForDrop = this.barMode && meas.metrics.barTravel !== undefined ? meas.metrics.barTravel * 180 : romDeg
        if (this.firstRom === undefined) this.firstRom = romForDrop
        else if (romForDrop < this.firstRom * ROM_DROP_RATIO) {
          issues.push(makeIssue('rom-drop', '疲れて可動域が狭くなっています', '可動域を保てる回数で止めるか、重量を下げましょう', 10))
        }
      }
      // 最下点が推定のレップは、下ろす時間も断定できないのでテンポの減点をしない
      if (!bottomEstimated && eccentricSec < FAST_DOWN_SEC) {
        issues.push(makeIssue('fast-down', '下ろす動作が速すぎます', '1〜3秒かけてコントロールして下ろしましょう', 10))
      }
    }

    const penalty = issues.reduce((s, i) => s + i.penalty, 0)
    const result: RepResult = {
      index: this.reps.length + 1,
      score: Math.max(0, Math.round(100 - penalty)),
      romDeg: round(romDeg, 1),
      romPct,
      eccentricSec,
      concentricSec,
      minAngle: round(minReported, 1),
      maxAngle: round(maxAngle, 1),
      issues,
      bottomT: fin.minT / 1000,
      startT: rep.startT / 1000,
    }
    result.metrics = meas.metrics
    // 速度低下の基準は最初の2レップ。バー軌道の基準は1レップ目（撮影条件が悪いレップは基準にしない）
    if (!excluded && meas.velocityNorm !== undefined && this.stats.firstVelocities.length < 2) {
      this.stats.firstVelocities.push(meas.velocityNorm)
    }
    // 1レップ目（撮影条件が悪い回は数えない）の軌道を基準にする
    const isFirstGood = this.reps.every(r => r.metrics?.placementOk === false || r.countOnly)
    if (!excluded && isFirstGood && meas.path) this.stats.firstPath = meas.path
    this.reps.push(result)

    const worst = issues.reduce<Issue | undefined>((w, i) => (!w || i.penalty > w.penalty ? i : w), undefined)
    this.lastCue = worst ? { text: worst.message, t } : undefined
  }

  private result(visible: boolean, angles: Record<string, number>, timeMs: number, liveCue?: string): FrameResult {
    let cue = liveCue
    if (!cue && this.lastCue && timeMs - this.lastCue.t < CUE_MS) cue = this.lastCue.text
    return { visible, angles, phase: this.phase, reps: [...this.reps], cue, ...(visible && this.side ? { side: this.side } : {}) }
  }
}

/**
 * セットの要約。key を渡すと、基準がないときの「伸びた位置まで動かせたか」を種目に合わせて判定する。
 * 省略時は shallow と partial-bottom の両方が無いことで判定する。
 */
export function summarizeSet(reps: RepResult[], key?: FormExerciseKey): SetSummary {
  if (reps.length === 0) return { reps: 0, avgScore: 0, mainIssues: [], lengthenedOk: false }

  // 撮影条件が悪かったレップ（placementOk=false）は回数には数えるが、平均点・崩れ・可動域の判定からは外す
  const total = reps.length
  const judged = reps.filter((r) => r.metrics?.placementOk !== false && !r.countOnly)
  if (judged.length === 0) return { reps: total, avgScore: 0, mainIssues: [], lengthenedOk: false }
  reps = judged
  const avgScore = Math.round(reps.reduce((s, r) => s + r.score, 0) / reps.length)

  const groups = new Map<string, { issue: Issue; count: number }>()
  for (const r of reps) {
    for (const i of r.issues) {
      const g = groups.get(i.code)
      if (g) g.count++
      else groups.set(i.code, { issue: i, count: 1 })
    }
  }
  const mainIssues = [...groups.values()]
    .sort((a, b) => b.count - a.count)
    .slice(0, 3)
    .map((g) => g.issue)

  let lengthenedOk: boolean
  if (reps.some((r) => r.romPct !== undefined)) {
    lengthenedOk = reps.every((r) => (r.romPct ?? 0) >= SHORT_ROM_RATIO)
  } else {
    const bad = (code: string) => reps.some((r) => r.issues.some((i) => i.code === code))
    if (key === 'squat' || key === 'bench') lengthenedOk = !bad('shallow')
    else if (key === 'curl') lengthenedOk = !bad('partial-bottom')
    else lengthenedOk = !bad('shallow') && !bad('partial-bottom')
  }
  return { reps: total, avgScore, mainIssues, lengthenedOk }
}

/**
 * 良いフォームの 1 レップから基準を作る。
 * @deprecated 自分の基準は baseline.ts の buildBaseline（条件の良い複数レップの中央値）で作る。旧形式の読み替えと互換のためだけに残している。
 */
export function baselineFrom(rep: RepResult): Baseline {
  const b: Baseline = { romDeg: rep.romDeg, minAngle: rep.minAngle, maxAngle: rep.maxAngle }
  if (rep.metrics?.trunkLeanMax !== undefined) b.trunkLeanMax = rep.metrics.trunkLeanMax
  return b
}


/**
 * 月ごとの振り返り用の集計（純粋関数）。計算の本体は logic.ts / stats.ts の関数を再利用する。
 * 日付は logic.ts の localToday と同じ「端末の現地時間の YYYY-MM-DD」。月は 'YYYY-MM' で表す。
 */
import { addDays, achievementRate, doneSets, volumeBetween, weeklyTarget } from './logic'
import { exerciseSeries } from './stats'
import type { SeriesPoint } from './stats'
import { muscleLevel } from './components/analysisView'
import type { MuscleLevel } from './components/analysisView'
import { CUT_FAST_LOSS_PCT, WEIGHT_LOSS_ALERT_PCT } from './weight'
import { MUSCLES } from './types'
import type { AppData, Muscle, Session } from './types'

/** 設計値・暫定：伸び・停滞を判定するのに、その月に必要な記録の回数（1回だけでは比べられない） */
export const GROWTH_MIN_SESSIONS = 2
/** 設計値・暫定：筋肉ごとの月レポートを出すのに必要な、その月の記録の回数 */
export const FULL_REPORT_MIN_SESSIONS = 2
/** 設計値・暫定：筋肉ごとの月レポートを出すのに必要な経過日数（今月の途中は1週未満だと週平均が不安定なため） */
export const FULL_REPORT_MIN_DAYS = 7
/** 設計値・暫定：月の最初に「前の月」を出す、月初からの日数（終わった月を振り返る時期） */
export const REVIEW_PREV_UNTIL_DAY = 7

const round1 = (n: number) => Math.round(n * 10) / 10
const pad2 = (n: number) => String(n).padStart(2, '0')

// ---------- 月の日付 ----------

export const monthOf = (date: string): string => date.slice(0, 7)

export function addMonths(month: string, n: number): string {
  const d = new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1 + n, 1)
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`
}

export const daysInMonth = (month: string): number =>
  new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0).getDate()

/** 月の1日 */
export const monthFirstDay = (month: string): string => `${month}-01`

/** 月の1日が月曜始まりで何列目か（月曜=0〜日曜=6） */
export const monthStartOffset = (month: string): number =>
  (new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1, 1).getDay() + 6) % 7

const hasDone = (s: Session) => s.entries.some(e => doneSets(e).length > 0)

/** 完了セットのある記録がいちばん古い月。記録がなければ undefined */
export function earliestRecordMonth(data: AppData): string | undefined {
  let min: string | undefined
  for (const s of data.sessions) {
    if (!hasDone(s)) continue
    if (min === undefined || s.date < min) min = s.date
  }
  return min === undefined ? undefined : monthOf(min)
}

const countSessionsIn = (data: AppData, from: string, to: string): number =>
  data.sessions.filter(s => s.date >= from && s.date < to && hasDone(s)).length

/** 月表示を開いたときの月。1〜7日、または今月の記録が2回未満なら前の月（ただし記録のある範囲まで） */
export function initialMonth(data: AppData, today: string): string {
  const current = monthOf(today)
  const earliest = earliestRecordMonth(data)
  if (earliest === undefined) return current
  const prev = addMonths(current, -1)
  if (prev < earliest) return current
  const day = Number(today.slice(8, 10))
  const thisMonthSessions = countSessionsIn(data, monthFirstDay(current), addDays(today, 1))
  return day <= REVIEW_PREV_UNTIL_DAY || thisMonthSessions < FULL_REPORT_MIN_SESSIONS ? prev : current
}

// ---------- 前月比の文言 ----------

/** 符号つきの数（負は U+2212 のマイナス） */
export function signed(n: number, digits = 1): string {
  const v = Math.round(n * 10 ** digits) / 10 ** digits
  if (v === 0) return '±0'
  return `${v > 0 ? '+' : '−'}${Math.abs(v).toFixed(digits).replace(/\.0+$/, '')}`
}

/** 「▲3回（前月 9回）」。色は付けず記号と数字だけで伝える。差が0なら「変わらず（前月 9回）」 */
export function diffText(cur: number, prev: number, unit: string, prevLabel: string, prevText = `${prev}${unit}`): string {
  const d = Math.round((cur - prev) * 10) / 10
  const head = d === 0 ? '変わらず' : `${d > 0 ? '▲' : '▼'}${Math.abs(d)}${unit}`
  return `${head}（${prevLabel} ${prevText}）`
}

// ---------- 集計 ----------

export interface PeriodStats {
  sessions: number
  totalSets: number
  /** 目標達成率（0〜1）。目標つきの記録がなければ undefined */
  rate: number | undefined
  /** 推定1RMの自己ベストを更新した種目の数（初めての記録は数えない） */
  prCount: number
}

/** [from, to) の集計。prCount は from より前の記録との比較 */
function periodStats(data: AppData, series: Map<string, SeriesPoint[]>, from: string, to: string): PeriodStats {
  const inRange = data.sessions.filter(s => s.date >= from && s.date < to)
  const prs = prList(data, series, from, to)
  return {
    sessions: inRange.filter(hasDone).length,
    totalSets: inRange.reduce((sum, s) => sum + s.entries.reduce((n, e) => n + doneSets(e).length, 0), 0),
    rate: achievementRate(data.sessions, from, to),
    prCount: prs.length,
  }
}

export interface MonthPr { name: string; e1rm: number; previous: number }

function prList(data: AppData, series: Map<string, SeriesPoint[]>, from: string, to: string): MonthPr[] {
  const out: MonthPr[] = []
  for (const ex of data.exercises) {
    let month = 0
    let before = 0
    for (const p of series.get(ex.id) ?? []) {
      if (p.date >= to) continue
      if (p.date >= from) month = Math.max(month, p.e1rm)
      else before = Math.max(before, p.e1rm)
    }
    if (before > 0 && month > before) out.push({ name: ex.name, e1rm: month, previous: before })
  }
  return out.sort((a, b) => b.e1rm / b.previous - a.e1rm / a.previous)
}

export interface MonthMuscle { muscle: Muscle; /** 週あたりの平均（小数1桁） */ volume: number; target: number; level: MuscleLevel }

export interface GrowthItem {
  name: string
  /** 推定1RMの伸び（%、小数1桁） */
  pct: number
  from: number
  to: number
  /** from の意味：前月の最高、またはその月の最初の記録 */
  basis: 'prevMonth' | 'monthStart'
}

export interface MonthWeight {
  points: { date: string; weight: number }[]
  first: number
  last: number
  diff: number
  /** 一言（良い・悪いの判断が要らないときは undefined） */
  comment: string | undefined
}

export type MonthState = 'noRecords' | 'emptyMonth' | 'sparse' | 'full'

export interface MonthReport {
  month: string
  isCurrent: boolean
  state: MonthState
  /** 集計に使った日数（今月の途中は今日まで） */
  elapsedDays: number
  /** 週平均の割る数（経過日数 ÷ 7） */
  weeks: number
  stats: PeriodStats
  /** 前月の集計。前月に記録がなければ undefined（「比べる月がありません」） */
  prev: PeriodStats | undefined
  /** 今月の途中のとき、前月の同じ日数までと比べている */
  prevSameDays: boolean
  /** 前の月に記録があるか（空の月の「前の月を見る」ボタン用） */
  prevHasRecords: boolean
  canGoPrev: boolean
  canGoNext: boolean
  muscles: MonthMuscle[]
  prs: MonthPr[]
  gainers: GrowthItem[]
  stalled: GrowthItem[]
  weight: MonthWeight | undefined
  trainedDays: number[]
  todayDay: number | undefined
}

/** 体重の変化に添える一言。目的に合わせる（'off' は付けない）。褒めすぎない */
export function weightComment(goal: AppData['bodyGoal'], first: number, last: number, firstDate: string, lastDate: string): string | undefined {
  const g = goal ?? 'gain'
  if (g === 'off') return undefined
  const spanDays = Math.round((new Date(`${lastDate}T00:00:00`).getTime() - new Date(`${firstDate}T00:00:00`).getTime()) / 86_400_000)
  // 短い期間の差は日々の変動が大きいので、最低でも1週間分として扱う
  const weeks = Math.max(spanDays / 7, 1)
  const pctPerWeek = ((last - first) / first) * 100 / weeks
  if (g === 'cut') {
    if (pctPerWeek < 0 && -pctPerWeek <= CUT_FAST_LOSS_PCT) return '減量のペースどおりです'
    if (pctPerWeek < -CUT_FAST_LOSS_PCT) return '減るペースがやや速めです'
    if (pctPerWeek > 0) return '体重が増えています'
    return undefined
  }
  if (pctPerWeek <= -WEIGHT_LOSS_ALERT_PCT) return '体重が減っています'
  if (pctPerWeek >= WEIGHT_LOSS_ALERT_PCT && g === 'maintain') return '体重が増えています'
  return undefined
}

/** 月のレポート。today は localToday() の値 */
export function monthReport(data: AppData, month: string, today: string): MonthReport {
  const thisMonth = monthOf(today)
  const isCurrent = month === thisMonth
  const from = monthFirstDay(month)
  const nextFrom = monthFirstDay(addMonths(month, 1))
  const elapsedDays = isCurrent ? Number(today.slice(8, 10)) : daysInMonth(month)
  const to = isCurrent ? addDays(today, 1) : nextFrom

  const series = new Map(data.exercises.map(ex => [ex.id, exerciseSeries(ex.id, data)]))
  const stats = periodStats(data, series, from, to)

  const prevMonth = addMonths(month, -1)
  const prevFrom = monthFirstDay(prevMonth)
  const prevTo = isCurrent ? addDays(prevFrom, Math.min(elapsedDays, daysInMonth(prevMonth))) : from
  const prevHasRecords = countSessionsIn(data, prevFrom, from) > 0
  const prev = prevHasRecords ? periodStats(data, series, prevFrom, prevTo) : undefined

  const earliest = earliestRecordMonth(data)
  const weeks = elapsedDays / 7

  let state: MonthState
  if (earliest === undefined) state = 'noRecords'
  else if (stats.sessions === 0) state = 'emptyMonth'
  else if (stats.sessions < FULL_REPORT_MIN_SESSIONS || elapsedDays < FULL_REPORT_MIN_DAYS) state = 'sparse'
  else state = 'full'

  // 筋肉ごと：月の合計を週数で割った週あたりの平均を、週の目標と同じ物差しで比べる
  let muscles: MonthMuscle[] = []
  if (state === 'full') {
    const vol = volumeBetween(data.sessions, data.exercises, from, to)
    muscles = MUSCLES
      .filter(m => (vol[m] ?? 0) > 0 || data.weeklyTargets[m] !== undefined)
      .map(muscle => {
        const volume = round1((vol[muscle] ?? 0) / weeks)
        const target = weeklyTarget(data.weeklyTargets, muscle)
        return { muscle, volume, target, level: muscleLevel(volume, target) }
      })
  }

  // 種目の伸び・停滞
  const gainers: GrowthItem[] = []
  const stalled: GrowthItem[] = []
  if (state === 'full') {
    for (const ex of data.exercises) {
      const pts = series.get(ex.id) ?? []
      const inMonth = pts.filter(p => p.date >= from && p.date < to)
      if (inMonth.length < GROWTH_MIN_SESSIONS) continue
      const best = Math.max(...inMonth.map(p => p.e1rm))
      const prevPts = pts.filter(p => p.date >= prevFrom && p.date < from)
      const basis: GrowthItem['basis'] = prevPts.length > 0 ? 'prevMonth' : 'monthStart'
      const base = basis === 'prevMonth' ? Math.max(...prevPts.map(p => p.e1rm)) : inMonth[0].e1rm
      if (base <= 0) continue
      const pct = round1(((best - base) / base) * 100)
      const item: GrowthItem = { name: ex.name, pct, from: base, to: best, basis }
      // 設計値・暫定：伸びが0より大きければ「伸びた」、0以下なら「止まっている」
      if (pct > 0) gainers.push(item)
      else stalled.push(item)
    }
    gainers.sort((a, b) => b.pct - a.pct)
    stalled.sort((a, b) => a.pct - b.pct)
  }

  // 体重
  const wPoints = data.sessions
    .filter(s => s.date >= from && s.date < to && typeof s.bodyWeight === 'number' && Number.isFinite(s.bodyWeight) && s.bodyWeight > 0)
    .map(s => ({ date: s.date, weight: s.bodyWeight as number }))
    .sort((a, b) => a.date.localeCompare(b.date))
  let weight: MonthWeight | undefined
  if (wPoints.length > 0) {
    const first = wPoints[0]
    const last = wPoints[wPoints.length - 1]
    weight = {
      points: wPoints,
      first: first.weight,
      last: last.weight,
      diff: round1(last.weight - first.weight),
      comment: wPoints.length >= 2 ? weightComment(data.bodyGoal, first.weight, last.weight, first.date, last.date) : undefined,
    }
  }

  const trainedDays = [...new Set(data.sessions.filter(s => s.date >= from && s.date < to && hasDone(s)).map(s => Number(s.date.slice(8, 10))))].sort((a, b) => a - b)

  return {
    month,
    isCurrent,
    state,
    elapsedDays,
    weeks,
    stats,
    prev,
    prevSameDays: isCurrent,
    prevHasRecords,
    canGoPrev: earliest !== undefined && month > earliest,
    canGoNext: earliest !== undefined && month < thisMonth,
    muscles,
    prs: state === 'full' ? prList(data, series, from, to) : [],
    gainers,
    stalled,
    weight,
    trainedDays,
    todayDay: isCurrent ? Number(today.slice(8, 10)) : undefined,
  }
}

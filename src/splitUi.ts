/**
 * 分割法のメニューを画面で使うための純粋関数（予定→記録への変換、確定・取り消し、下見の手直し、判定）。
 * 計算そのもの（種目選び・セット数の割り振り）は split.ts にある。
 */
import type { CatalogItem } from './catalog'
import type { AppData, Condition, Entry, Exercise, Muscle, Schedule, Session, SetLog, SplitDay, SplitPlan } from './types'
import { MUSCLES } from './types'
import { WEEKLY_MAX, addVolume, planExercise, weeklyTarget } from './logic'
import { muscleLevel } from './components/analysisView'
import type { Volume } from './logic'
import { MAX_SETS_PER_EX, SPLIT_DAY_LABELS, dayHasExercises, nextSplitDay } from './split'
import type { Shortfall } from './split'

const EPS = 1e-9

/** 予定のない人が最初に作る予定の開始時刻（設定画面と同じ） */
export const DEFAULT_SCHEDULE_TIME = '19:00'

// ---------- 今日の記録 ----------

/** 完了したセットが1つでもあるか（あれば「始めた記録」。メニューの入れ替えで触らない） */
export const sessionHasDone = (s: Session | undefined): boolean => !!s && s.entries.some(e => e.sets.some(x => x.done))

/** 今日の記録に種目がまだ無いか（無ければメニューを「予定」として並べる） */
export const isTodayBlank = (s: Session | undefined): boolean => !s || s.entries.length === 0

/** 種目も調子・体重・メモもない空の記録か（入れ替えで空になった記録を残さないため） */
const isEmptySession = (s: Session): boolean =>
  s.entries.length === 0 && s.condition === undefined && s.bodyWeight === undefined && !(s.note ?? '').trim()

/** 日の名前（例「B 下半身」）。plan の並び順で A, B, C… を振る */
export function dayLabel(plan: SplitPlan, day: SplitDay): string {
  const i = Math.max(0, plan.days.findIndex(d => d.id === day.id))
  return `${String.fromCharCode(65 + (i % 26))} ${SPLIT_DAY_LABELS[day.kind]}`
}

/** 日の記号（A, B, C…） */
export function dayLetter(plan: SplitPlan, day: SplitDay): string {
  return String.fromCharCode(65 + (Math.max(0, plan.days.findIndex(d => d.id === day.id)) % 26))
}

// ---------- 予定 → 記録 ----------

/** 目標から Entry を作る（セットは目標の数だけ未完了で並べ、限界テストの日は最終セットに印を付ける） */
export function entryFromTarget(ex: Exercise, target: NonNullable<Entry['target']>, splitDayId?: string): Entry {
  const weight = target.kind === 'first' ? 0 : target.weight
  const sets: SetLog[] = Array.from({ length: target.sets }, () => ({ weight, reps: target.reps, done: false }))
  if (target.amrap && sets.length > 0) sets[sets.length - 1] = { ...sets[sets.length - 1], amrap: true }
  return { exerciseId: ex.id, target, sets, ...(splitDayId ? { splitDayId } : {}) }
}

/**
 * メニューの日の種目を Entry にする。セット数はメニューの値（planExercise の baseSets）。
 * 登録されていない種目は飛ばす。保存はしない（呼ぶ側が、始めた時点で session に入れる）。
 */
export function planEntriesForDay(data: AppData, day: SplitDay, today: string, condition: Condition): Entry[] {
  const byId = new Map(data.exercises.map(e => [e.id, e]))
  let planned: Volume = {}
  const out: Entry[] = []
  for (const it of day.items) {
    const ex = byId.get(it.exerciseId)
    if (!ex) continue
    const target = planExercise(ex, data, today, condition, planned, it.sets)
    planned = addVolume(planned, ex, target.sets)
    out.push(entryFromTarget(ex, target, day.id))
  }
  return out
}

/**
 * 記録画面に「予定」として並べる日。メニューがあり、今日の記録に種目がまだ無いときだけ。
 * override（今日だけ別の日にする）があればその日、なければ順番で次の日。種目が1つも使えない日は undefined。
 */
export function plannedDayFor(data: AppData, session: Session | undefined, today: string, overrideId?: string): SplitDay | undefined {
  const plan = data.splitPlan
  if (!plan || !isTodayBlank(session) || session?.noPlan) return undefined
  const day = (overrideId ? plan.days.find(d => d.id === overrideId) : undefined) ?? nextSplitDay(data, today)
  if (!day) return undefined
  return dayHasExercises(day, data) ? day : undefined
}

/**
 * 「メニューを使わずに記録」：始めた記録（完了セットなし）からメニュー由来の種目を外し、今日はメニューを使わない印（noPlan）を付ける。
 * 完了セットがある・今日の記録がないときは何も変えない（記録がないときは画面の中の状態だけで足りる）。
 */
export function skipTodayPlan(data: AppData, today: string): AppData {
  const cur = data.sessions.find(s => s.date === today)
  if (!cur || sessionHasDone(cur)) return data
  const next: Session = { ...cur, entries: cur.entries.filter(e => !e.splitDayId), noPlan: true }
  return { ...data, sessions: data.sessions.map(s => (s === cur ? next : s)) }
}

/** 記録の中のメニューの日（splitDayId が plan にある最初のもの） */
export function sessionPlanDay(plan: SplitPlan | undefined, session: Session | undefined): SplitDay | undefined {
  if (!plan || !session) return undefined
  for (const e of session.entries) {
    const d = e.splitDayId ? plan.days.find(x => x.id === e.splitDayId) : undefined
    if (d) return d
  }
  return undefined
}

/**
 * 始めた記録（完了セットなし）のメニューの日を別の日に入れ替える（今日だけ）。
 * 手で足した種目は残す。完了セットがあれば何も変えない。
 */
export function swapTodayPlanDay(data: AppData, today: string, dayId: string, condition: Condition): AppData {
  const day = data.splitPlan?.days.find(d => d.id === dayId)
  const cur = data.sessions.find(s => s.date === today)
  if (!day || !cur || sessionHasDone(cur)) return data
  const entries = planEntriesForDay(data, day, today, condition)
  const next: Session = { ...cur, entries: [...entries, ...cur.entries.filter(e => !e.splitDayId)] }
  return { ...data, sessions: data.sessions.map(s => (s === cur ? next : s)) }
}

// ---------- 確定・取り消し ----------

export interface PlanSnapshot {
  /** 確定した日（YYYY-MM-DD）。取り消すときに、日付をまたいでも確定時の今日の記録を扱うため */
  today: string
  splitPlan: SplitPlan | undefined
  previousSplitPlan: SplitPlan | undefined
  schedule: Schedule | undefined
  /** 今日の記録を入れ替えたときだけ、入れ替える前の記録（なければ undefined） */
  todaySession: Session | undefined
  restoreToday: boolean
}

export type ConfirmMode = 'none' | 'replaced' | 'kept'

/**
 * メニューを確定する。過去の記録は変えない。
 * - 今日に完了セットがある → 今日はそのまま（'kept'。新しいメニューは次回から）
 * - 完了セットがなく、今日にメニュー由来の種目がある → それを外す（'replaced'。記録画面では新しいメニューが予定に並ぶ）
 * - 古いメニューは previousSplitPlan に1つだけ残す。weekdays が渡されれば予定の曜日（schedule）も更新する
 */
export function confirmPlan(
  data: AppData, plan: SplitPlan, today: string, weekdays?: number[],
): { data: AppData; mode: ConfirmMode; snapshot: PlanSnapshot } {
  const cur = data.sessions.find(s => s.date === today)
  let sessions = data.sessions
  let mode: ConfirmMode = 'none'
  let restoreToday = false
  if (cur && sessionHasDone(cur)) mode = 'kept'
  else if (cur && cur.entries.some(e => e.splitDayId)) {
    mode = 'replaced'
    restoreToday = true
    const next: Session = { ...cur, entries: cur.entries.filter(e => !e.splitDayId) }
    sessions = isEmptySession(next) ? sessions.filter(s => s !== cur) : sessions.map(s => (s === cur ? next : s))
  }
  const snapshot: PlanSnapshot = {
    today, splitPlan: data.splitPlan, previousSplitPlan: data.previousSplitPlan, schedule: data.schedule,
    todaySession: restoreToday ? cur : undefined, restoreToday,
  }
  const out: AppData = { ...data, sessions, splitPlan: plan }
  const previous = data.splitPlan ?? data.previousSplitPlan
  if (previous) out.previousSplitPlan = previous
  if (weekdays && weekdays.length > 0) {
    out.schedule = { days: [...new Set(weekdays)].sort((a, b) => a - b), time: data.schedule?.time ?? DEFAULT_SCHEDULE_TIME }
  }
  return { data: out, mode, snapshot }
}

/** 取り消すとき、入れ替えた今日の記録を戻せるか。確定の日の記録に完了セットができていたら戻さない（その記録を守るため） */
export function canRestoreToday(data: AppData, snap: PlanSnapshot): boolean {
  if (!snap.restoreToday || !snap.todaySession) return false
  return !sessionHasDone(data.sessions.find(s => s.date === snap.today))
}

/**
 * confirmPlan の取り消し。メニュー・1つ前・予定の曜日を戻し、入れ替えた今日の記録も戻す。
 * 日付は確定時の値（snap.today）。取り消すまでに今日の記録に完了セットができていたら、記録は戻さずメニューだけ戻す
 */
export function undoConfirm(data: AppData, snap: PlanSnapshot): AppData {
  const out: AppData = { ...data }
  if (snap.splitPlan) out.splitPlan = snap.splitPlan
  else delete out.splitPlan
  if (snap.previousSplitPlan) out.previousSplitPlan = snap.previousSplitPlan
  else delete out.previousSplitPlan
  if (snap.schedule) out.schedule = snap.schedule
  else delete out.schedule
  if (canRestoreToday(data, snap) && snap.todaySession) {
    out.sessions = [...data.sessions.filter(s => s.date !== snap.today), snap.todaySession]
  }
  return out
}

/** 今のメニューと1つ前のメニューを入れ替える（「1つ前に戻す」。もう一度押すと元に戻る）。1つ前がなければそのまま */
export function swapWithPrevious(data: AppData): AppData {
  if (!data.previousSplitPlan) return data
  const out: AppData = { ...data, splitPlan: data.previousSplitPlan }
  if (data.splitPlan) out.previousSplitPlan = data.splitPlan
  else delete out.previousSplitPlan
  return out
}

// ---------- 種目の削除 ----------

export const planHasExercise = (plan: SplitPlan | undefined, exerciseId: string): boolean =>
  !!plan && plan.days.some(d => d.items.some(i => i.exerciseId === exerciseId))

const withoutExercise = (plan: SplitPlan, exerciseId: string): SplitPlan => ({
  ...plan, days: plan.days.map(d => ({ ...d, items: d.items.filter(i => i.exerciseId !== exerciseId) })),
})

/** 種目を消すとき、メニュー（と1つ前のメニュー）からも外す。記録は変えない */
export function removeExerciseFromPlans(data: AppData, exerciseId: string): AppData {
  const out: AppData = { ...data }
  if (data.splitPlan) out.splitPlan = withoutExercise(data.splitPlan, exerciseId)
  if (data.previousSplitPlan) out.previousSplitPlan = withoutExercise(data.previousSplitPlan, exerciseId)
  return out
}

// ---------- 下見の手直し ----------

/** 手直し：キーは「日の id:種目の id」。数値はセット数、null は外す */
export type PlanEdits = Record<string, number | null>
export const editKey = (dayId: string, exerciseId: string) => `${dayId}:${exerciseId}`

/** 手直しを反映したメニュー。セット数は 1〜MAX_SETS_PER_EX に収める。手で変えた項目には manual を付ける（週の初めの組み直しで上書きしない） */
export function applyEdits(plan: SplitPlan, edits: PlanEdits): SplitPlan {
  return {
    ...plan,
    days: plan.days.map(d => ({
      ...d,
      items: d.items.flatMap(it => {
        const e = edits[editKey(d.id, it.exerciseId)]
        if (e === null) return []
        if (e === undefined) return [it]
        return [{ ...it, sets: Math.min(MAX_SETS_PER_EX, Math.max(1, Math.round(e))), manual: true }]
      }),
    })),
  }
}

export interface Verdict {
  total: number
  inRange: number
  short: Muscle[]
  over: Muscle[]
  /** 画面の3段階（analysisView の段階と同じ定義）：あと少し（目標の70%以上）／不足（70%未満） */
  near: Muscle[]
  low: Muscle[]
}

/** 筋肉ごとの週の見込みが目標の範囲内（目標以上・WEEKLY_MAX 以下）か数える。near・low は不足の筋肉を段階で分けたもの */
export function planVerdict(volume: Volume, targets: AppData['weeklyTargets']): Verdict {
  const short: Muscle[] = []
  const over: Muscle[] = []
  const near: Muscle[] = []
  const low: Muscle[] = []
  for (const m of MUSCLES) {
    const v = volume[m] ?? 0
    const t = weeklyTarget(targets, m)
    if (v > WEEKLY_MAX + EPS) over.push(m)
    else if (v < t - EPS) {
      short.push(m)
      if (muscleLevel(v, t) === 'close') near.push(m)
      else low.push(m)
    }
  }
  return { total: MUSCLES.length, inRange: MUSCLES.length - short.length - over.length, short, over, near, low }
}

/** 目標に届かない筋肉（差の大きい順） */
export function shortfallsOf(volume: Volume, targets: AppData['weeklyTargets']): Shortfall[] {
  return MUSCLES
    .map(m => ({ muscle: m, target: weeklyTarget(targets, m), projected: volume[m] ?? 0 }))
    .filter(s => s.projected < s.target - EPS)
    .sort((a, b) => (b.target - b.projected) - (a.target - a.projected))
}

/**
 * 足りない筋肉に、カタログから提案する種目（未登録のもの。多関節 → 重さを足しやすい順 → 名前順）。
 * buildSplitPlan の missing に候補がない筋肉（時間の都合で枠が外れた筋肉）の代わりに使う。なければ undefined
 */
export function suggestForMuscle(muscle: Muscle, exercises: Exercise[], catalog: CatalogItem[]): CatalogItem | undefined {
  const owned = new Set(exercises.map(e => e.name))
  return catalog
    .filter(c => !owned.has(c.name) && c.primary.includes(muscle))
    .sort((a, b) =>
      Number(!!b.compound) - Number(!!a.compound) || (b.loadability ?? 0) - (a.loadability ?? 0) || a.name.localeCompare(b.name, 'ja'))[0]
}

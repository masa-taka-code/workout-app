import { describe, expect, it } from 'vitest'
import { CATALOG, catalogToExercise } from './catalog'
import { buildSplitPlan, projectedVolume, splitOptions } from './split'
import {
  applyEdits, confirmPlan, dayLabel, editKey, isTodayBlank, planEntriesForDay, planHasExercise, planVerdict, plannedDayFor,
  canRestoreToday, removeExerciseFromPlans, sessionHasDone, shortfallsOf, skipTodayPlan, suggestForMuscle, swapTodayPlanDay, swapWithPrevious, undoConfirm,
} from './splitUi'
import { defaultData } from './storage'
import type { AppData, Exercise, Session, SplitPlan } from './types'
import { MUSCLES } from './types'

const TODAY = '2026-11-30'
const rich = (): Exercise[] => CATALOG.map((c, i) => ({ id: `c${i}`, ...catalogToExercise(c) }))
const mk = (): { data: AppData; plan: SplitPlan } => {
  const data: AppData = { ...defaultData(), exercises: rich() }
  const kinds = splitOptions(3)[0].kinds
  const plan = buildSplitPlan(data, CATALOG, TODAY, { type: 'full', kinds }).plan
  return { data: { ...data, splitPlan: plan }, plan }
}
const sess = (date: string, entries: Session['entries'], extra: Partial<Session> = {}): Session => ({ id: date, date, entries, ...extra })
const doneEntry = (exerciseId: string, splitDayId?: string) => ({
  exerciseId, splitDayId, sets: [{ weight: 50, reps: 8, done: true }],
})

describe('予定の日と記録の判定', () => {
  it('今日の記録が空かどうか', () => {
    expect(isTodayBlank(undefined)).toBe(true)
    expect(isTodayBlank(sess(TODAY, [], { condition: 'good' }))).toBe(true)
    expect(isTodayBlank(sess(TODAY, [doneEntry('c0')]))).toBe(false)
  })
  it('メニューがあり今日の記録に種目がなければ、順番で次の日を予定にする', () => {
    const { data, plan } = mk()
    expect(plannedDayFor(data, undefined, TODAY)?.id).toBe(plan.days[0].id)
    const past = sess('2026-11-28', [doneEntry(plan.days[0].items[0].exerciseId, plan.days[0].id)])
    expect(plannedDayFor({ ...data, sessions: [past] }, undefined, TODAY)?.id).toBe(plan.days[1].id)
  })
  it('今日の種目があるとき・メニューがないときは予定なし。override で別の日にできる', () => {
    const { data, plan } = mk()
    expect(plannedDayFor(data, sess(TODAY, [doneEntry('c0')]), TODAY)).toBeUndefined()
    expect(plannedDayFor({ ...data, splitPlan: undefined }, undefined, TODAY)).toBeUndefined()
    expect(plannedDayFor(data, undefined, TODAY, plan.days[2].id)?.id).toBe(plan.days[2].id)
    expect(plannedDayFor(data, undefined, TODAY, 'nothing')?.id).toBe(plan.days[0].id)
  })
  it('日の名前は並び順の記号と種類', () => {
    const { plan } = mk()
    expect(dayLabel(plan, plan.days[1])).toBe('B 全身')
  })
})

describe('予定を記録にする', () => {
  it('セット数はメニューの値で、splitDayId が付き、未完了のセットだけが並ぶ', () => {
    const { data, plan } = mk()
    const day = plan.days[0]
    const entries = planEntriesForDay(data, day, TODAY, 'normal')
    expect(entries.map(e => e.exerciseId)).toEqual(day.items.map(i => i.exerciseId))
    entries.forEach((e, i) => {
      expect(e.sets).toHaveLength(day.items[i].sets)
      expect(e.splitDayId).toBe(day.id)
      expect(e.sets.every(s => !s.done)).toBe(true)
    })
  })
  it('登録されていない種目は飛ばす', () => {
    const { data, plan } = mk()
    const day = { ...plan.days[0], items: [{ exerciseId: 'ghost', sets: 3 }, ...plan.days[0].items.slice(0, 1)] }
    expect(planEntriesForDay(data, day, TODAY, 'normal')).toHaveLength(1)
  })
})

describe('確定と取り消し', () => {
  it('今日の記録がなければ、メニューだけ入れ替わり、古いメニューが1つ前になる', () => {
    const { data, plan } = mk()
    const next = { ...plan, minutes: 90 }
    const r = confirmPlan(data, next, TODAY)
    expect(r.mode).toBe('none')
    expect(r.data.splitPlan).toBe(next)
    expect(r.data.previousSplitPlan).toBe(plan)
    expect(undoConfirm(r.data, r.snapshot).splitPlan).toBe(plan)
    expect(undoConfirm(r.data, r.snapshot).previousSplitPlan).toBeUndefined()
  })
  it('完了セットがある今日の記録と過去の記録は変えない（kept）', () => {
    const { data, plan } = mk()
    const sessions = [sess('2026-11-28', [doneEntry('c1', plan.days[0].id)]), sess(TODAY, [doneEntry('c0', plan.days[0].id)])]
    const r = confirmPlan({ ...data, sessions }, { ...plan, minutes: 90 }, TODAY)
    expect(r.mode).toBe('kept')
    expect(r.data.sessions).toBe(sessions)
  })
  it('完了セットがなければ、今日のメニュー由来の種目だけ外す（手で足した種目と調子は残す）', () => {
    const { data, plan } = mk()
    const manual = { exerciseId: 'c2', sets: [{ weight: 0, reps: 8, done: false }] }
    const planned = { exerciseId: 'c0', splitDayId: plan.days[0].id, sets: [{ weight: 0, reps: 8, done: false }] }
    const today = sess(TODAY, [planned, manual], { condition: 'good' })
    const past = sess('2026-11-28', [doneEntry('c1', plan.days[0].id)])
    const r = confirmPlan({ ...data, sessions: [past, today] }, { ...plan, minutes: 90 }, TODAY)
    expect(r.mode).toBe('replaced')
    expect(r.data.sessions[0]).toBe(past)
    expect(r.data.sessions[1].entries).toEqual([manual])
    expect(r.data.sessions[1].condition).toBe('good')
    // 取り消すと入れ替え前の今日の記録に戻る
    const back = undoConfirm(r.data, r.snapshot)
    expect(back.sessions.find(s => s.date === TODAY)).toBe(today)
  })
  it('入れ替えて空になった今日の記録は残さない', () => {
    const { data, plan } = mk()
    const planned = { exerciseId: 'c0', splitDayId: plan.days[0].id, sets: [{ weight: 0, reps: 8, done: false }] }
    const r = confirmPlan({ ...data, sessions: [sess(TODAY, [planned])] }, { ...plan, minutes: 90 }, TODAY)
    expect(r.data.sessions).toEqual([])
  })
  it('曜日を渡すと schedule.days を更新し、時刻は残す。取り消しで戻る', () => {
    const { data, plan } = mk()
    const d = { ...data, schedule: { days: [2], time: '07:00' } }
    const r = confirmPlan(d, plan, TODAY, [5, 1, 3])
    expect(r.data.schedule).toEqual({ days: [1, 3, 5], time: '07:00' })
    expect(undoConfirm(r.data, r.snapshot).schedule).toEqual({ days: [2], time: '07:00' })
  })
  it('1つ前のメニューと入れ替える。もう一度で元に戻る。1つ前がなければ何もしない', () => {
    const { data, plan } = mk()
    expect(swapWithPrevious(data)).toBe(data)
    const prev = { ...plan, minutes: 45 }
    const a = swapWithPrevious({ ...data, previousSplitPlan: prev })
    expect(a.splitPlan).toBe(prev)
    expect(a.previousSplitPlan).toBe(plan)
    expect(swapWithPrevious(a).splitPlan).toBe(plan)
  })
})

describe('今日だけ別の日にする', () => {
  it('完了セットがなければ、メニュー由来の種目だけ新しい日に入れ替える', () => {
    const { data, plan } = mk()
    const manual = { exerciseId: 'c2', sets: [{ weight: 0, reps: 8, done: false }] }
    const planned = planEntriesForDay(data, plan.days[0], TODAY, 'normal')
    const d = { ...data, sessions: [sess(TODAY, [...planned, manual])] }
    const r = swapTodayPlanDay(d, TODAY, plan.days[1].id, 'normal')
    const es = r.sessions[0].entries
    expect(es.filter(e => e.splitDayId).every(e => e.splitDayId === plan.days[1].id)).toBe(true)
    expect(es.filter(e => !e.splitDayId)).toEqual([manual])
  })
  it('完了セットがあれば変えない', () => {
    const { data, plan } = mk()
    const d = { ...data, sessions: [sess(TODAY, [doneEntry('c0', plan.days[0].id)])] }
    expect(swapTodayPlanDay(d, TODAY, plan.days[1].id, 'normal')).toBe(d)
    expect(sessionHasDone(d.sessions[0])).toBe(true)
  })
})

describe('種目の削除と下見の手直し', () => {
  it('種目を消すとメニューと1つ前のメニューからも外れる。記録は変えない', () => {
    const { data, plan } = mk()
    const id = plan.days[0].items[0].exerciseId
    expect(planHasExercise(plan, id)).toBe(true)
    const sessions = [sess('2026-11-28', [doneEntry(id, plan.days[0].id)])]
    const r = removeExerciseFromPlans({ ...data, sessions, previousSplitPlan: plan }, id)
    expect(planHasExercise(r.splitPlan, id)).toBe(false)
    expect(planHasExercise(r.previousSplitPlan, id)).toBe(false)
    expect(r.sessions).toBe(sessions)
    expect(removeExerciseFromPlans({ ...data, splitPlan: undefined }, id).splitPlan).toBeUndefined()
  })
  it('手直し：セット数は1〜5に収め、null は外す。元は変えない', () => {
    const { plan } = mk()
    const d = plan.days[0]
    const [a, b] = d.items
    const r = applyEdits(plan, { [editKey(d.id, a.exerciseId)]: 9, [editKey(d.id, b.exerciseId)]: null })
    expect(r.days[0].items[0].sets).toBe(5)
    expect(r.days[0].items.some(i => i.exerciseId === b.exerciseId)).toBe(false)
    expect(plan.days[0].items).toHaveLength(d.items.length)
    expect(applyEdits(plan, { [editKey(d.id, a.exerciseId)]: 0 }).days[0].items[0].sets).toBe(1)
  })
  it('判定：目標以上・上限以下が範囲内。外した種目の分だけ不足が増える', () => {
    const { data, plan } = mk()
    const v = projectedVolume(plan, data.exercises)
    const ok = planVerdict(v, data.weeklyTargets)
    expect(ok.total).toBe(12)
    expect(ok.inRange + ok.short.length + ok.over.length).toBe(12)
    const stripped = applyEdits(plan, Object.fromEntries(plan.days.flatMap(d => d.items.map(i => [editKey(d.id, i.exerciseId), null]))))
    const none = planVerdict(projectedVolume(stripped, data.exercises), data.weeklyTargets)
    expect(none.inRange).toBe(0)
    expect(shortfallsOf({}, {})).toHaveLength(12)
    expect(shortfallsOf({ 胸: 10 }, {}).some(s => s.muscle === '胸')).toBe(false)
  })
})

describe('足りない筋肉への提案', () => {
  it('未登録のカタログ種目だけを、その筋肉が主働筋のものから返す', () => {
    const owned = rich().filter(e => e.name !== 'カーフレイズ')
    const calf = CATALOG.filter(c => c.primary.includes('ふくらはぎ')).map(c => c.name)
    const got = suggestForMuscle('ふくらはぎ', owned, CATALOG)
    expect(got && calf.includes(got.name)).toBe(true)
    expect(owned.some(e => e.name === got?.name)).toBe(false)
    expect(suggestForMuscle('ふくらはぎ', rich(), CATALOG)).toBeUndefined()
  })
})

describe('種目のない日は飛ばす', () => {
  it('順番の次が空の日なら、その次の日を予定にする。全部空なら予定なし', () => {
    const { data, plan } = mk()
    const emptied: SplitPlan = { ...plan, days: plan.days.map((d, i) => (i === 1 ? { ...d, items: [] } : d)) }
    const d = { ...data, splitPlan: emptied, sessions: [sess('2026-11-28', [doneEntry('c0', plan.days[0].id)])] }
    expect(plannedDayFor(d, undefined, TODAY)?.id).toBe(plan.days[2].id)
    const none: SplitPlan = { ...plan, days: plan.days.map(x => ({ ...x, items: [] })) }
    expect(plannedDayFor({ ...data, splitPlan: none }, undefined, TODAY)).toBeUndefined()
  })
  it('今日はメニューを使わない印（noPlan）があれば予定を出さない', () => {
    const { data } = mk()
    expect(plannedDayFor(data, sess(TODAY, [], { noPlan: true }), TODAY)).toBeUndefined()
  })
})

describe('メニューを使わずに記録', () => {
  it('始めた記録（完了セットなし）からメニュー由来の種目だけ外し、noPlan を付ける。手で足した種目・調子は残す', () => {
    const { data, plan } = mk()
    const manual = { exerciseId: 'c2', sets: [{ weight: 0, reps: 8, done: false }] }
    const planned = { exerciseId: 'c0', splitDayId: plan.days[0].id, sets: [{ weight: 0, reps: 8, done: false }] }
    const cur = sess(TODAY, [planned, manual], { condition: 'good' })
    const out = skipTodayPlan({ ...data, sessions: [cur] }, TODAY)
    expect(out.sessions[0].entries).toEqual([manual])
    expect(out.sessions[0].noPlan).toBe(true)
    expect(out.sessions[0].condition).toBe('good')
    // 保存したあと（再読み込み相当）でも、今日の予定は出ない
    expect(plannedDayFor(out, out.sessions[0], TODAY)).toBeUndefined()
  })
  it('完了セットがある・今日の記録がないときは何も変えない', () => {
    const { data, plan } = mk()
    const done = { ...data, sessions: [sess(TODAY, [doneEntry('c0', plan.days[0].id)])] }
    expect(skipTodayPlan(done, TODAY)).toBe(done)
    expect(skipTodayPlan(data, TODAY)).toBe(data)
  })
})

describe('取り消しの日付と今日の記録', () => {
  const setup = () => {
    const { data, plan } = mk()
    const planned = { exerciseId: 'c0', splitDayId: plan.days[0].id, sets: [{ weight: 0, reps: 8, done: false }] }
    const today = sess(TODAY, [planned])
    const r = confirmPlan({ ...data, sessions: [today] }, { ...plan, minutes: 90 }, TODAY)
    return { r, today, plan }
  }
  it('スナップショットに確定した日を持ち、日付が変わっても確定時の今日の記録を戻す', () => {
    const { r, today } = setup()
    expect(r.snapshot.today).toBe(TODAY)
    expect(canRestoreToday(r.data, r.snapshot)).toBe(true)
    const back = undoConfirm(r.data, r.snapshot)
    expect(back.sessions.find(s => s.date === TODAY)).toBe(today)
  })
  it('取り消すまでに今日の記録に完了セットができていたら、記録は戻さずメニューだけ戻す', () => {
    const { r, plan } = setup()
    const done = sess(TODAY, [doneEntry('c3', plan.days[0].id)])
    const now = { ...r.data, sessions: [done] }
    expect(canRestoreToday(now, r.snapshot)).toBe(false)
    const back = undoConfirm(now, r.snapshot)
    expect(back.sessions).toEqual([done])
    expect(back.splitPlan).toBe(plan)
  })
})

describe('手で変えた項目の印と判定の3段階', () => {
  it('applyEdits：数値で変えた項目に manual が付き、変えていない項目には付かない', () => {
    const { plan } = mk()
    const it0 = plan.days[0].items[0]
    const out = applyEdits(plan, { [editKey(plan.days[0].id, it0.exerciseId)]: 4 })
    expect(out.days[0].items[0]).toEqual({ ...it0, sets: 4, manual: true })
    expect(out.days[0].items[1].manual).toBeUndefined()
  })
  it('planVerdict：範囲内・あと少し（目標の70%以上）・不足（70%未満）・上限超えに分ける', () => {
    const targets = Object.fromEntries(MUSCLES.map(m => [m, 10])) as AppData['weeklyTargets']
    const vol = { 胸: 10, 背中: 8, 肩前部: 7, 肩側部: 6.9, 肩後部: 21 }
    const v = planVerdict(vol, targets)
    expect(v.near).toEqual(['背中', '肩前部'])
    expect(v.low).toContain('肩側部')
    expect(v.low).not.toContain('背中')
    expect(v.over).toEqual(['肩後部'])
    expect(v.inRange).toBe(1)
    expect(v.inRange + v.near.length + v.low.length + v.over.length).toBe(v.total)
  })
})

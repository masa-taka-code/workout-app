import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defaultData, loadData, normalizeData } from './storage'
import type { Exercise } from './types'

const base = () => ({ ...defaultData() })

describe('normalizeData（壊れたデータの補正）', () => {
  it('entries の無い session は空の entries で残す（メモ・体重を失わない）。日付の無い session は捨てる', () => {
    const d = normalizeData({
      ...base(),
      sessions: [{ id: 'a', date: '2026-11-20', note: 'メモ' }, { id: 'b', date: '2026-11-21', entries: [] }, { id: 'c' }],
    })
    expect(d?.sessions.map(s => s.id)).toEqual(['a', 'b'])
    expect(d?.sessions[0].entries).toEqual([])
    expect(d?.sessions[0].note).toBe('メモ')
  })
  it('sets の無い entry は捨て、他は残す', () => {
    const d = normalizeData({
      ...base(),
      sessions: [{ id: 'a', date: '2026-11-20', entries: [{ exerciseId: 'x' }, { exerciseId: 'y', sets: [] }] }],
    })
    expect(d?.sessions[0].entries.map(e => e.exerciseId)).toEqual(['y'])
  })
  it('set の weight が文字列・欠けていても数値に補正し、done は boolean にする', () => {
    const d = normalizeData({
      ...base(),
      sessions: [{ id: 'a', date: '2026-11-20', entries: [{ exerciseId: 'y', sets: [{ weight: '50', reps: 8, done: true }, { weight: 'abc' }, null] }] }],
    })
    expect(d?.sessions[0].entries[0].sets).toEqual([
      { weight: 50, reps: 8, done: true },
      { weight: 0, reps: 0, done: false },
    ])
  })
  it('weeklyTargets が配列なら空のオブジェクトにする', () => {
    expect(normalizeData({ ...base(), weeklyTargets: [1, 2] })?.weeklyTargets).toEqual({})
  })
  it('name の無い種目は捨てる', () => {
    const d = normalizeData({ ...base(), exercises: [{ id: 'a' }, { id: 'b', name: 'テスト' }] })
    expect(d?.exercises.map(e => e.id)).toEqual(['b'])
  })
  it('形式が違えば undefined', () => {
    expect(normalizeData({ version: 2 })).toBeUndefined()
  })
})

describe('normalizeData（種目・週目標・セッションid）', () => {
  const exOf = (raw: Record<string, unknown>) =>
    normalizeData({ ...base(), exercises: [{ id: 'a', name: 'テスト', ...raw }] })?.exercises[0] as Exercise

  it('primary: null や筋肉にない値は既定値（part からの fallback）に戻る', () => {
    expect(exOf({ part: '胸', primary: null, secondary: 'x' }).primary).toEqual(['胸'])
    expect(exOf({ part: '胸', primary: null, secondary: 'x' }).secondary).toEqual([])
    expect(exOf({ part: '脚', primary: ['ほげ'] }).primary).toEqual(['大腿四頭筋'])
    expect(exOf({ primary: ['胸', 3, 'ほげ'], secondary: ['背中', 'ほげ'] })).toMatchObject({ primary: ['胸'], secondary: ['背中'] })
  })
  it('壊れた数値は既定値に戻り、他の項目は残る', () => {
    const e = exOf({ repMin: 'abc', repMax: NaN, sets: 2.5, increment: 0, targetRir: -1, part: 5, equipment: 'machine' })
    expect(e).toMatchObject({ repMin: 8, repMax: 12, sets: 3, increment: 2.5, targetRir: 2, part: 'その他', equipment: 'machine' })
  })
  it('正しい数値はそのまま残す', () => {
    expect(exOf({ repMin: 5, repMax: 7, sets: 4, increment: 1, targetRir: 0 })).toMatchObject({ repMin: 5, repMax: 7, sets: 4, increment: 1, targetRir: 0 })
  })
  it('repMin > repMax なら両方を既定値にする', () => {
    expect(exOf({ repMin: 15, repMax: 6 })).toMatchObject({ repMin: 8, repMax: 12 })
  })
  it('weeklyTargets：文字列・未知キーは捨て、範囲外は 10〜20 に収める', () => {
    const d = normalizeData({ ...base(), weeklyTargets: { 胸: '12', 背中: 25, 肩前部: 3, 臀筋: 14, ほげ: 15, 腹筋: NaN } })
    expect(d?.weeklyTargets).toEqual({ 背中: 20, 肩前部: 10, 臀筋: 14 })
  })
  it('session の id が無い・空・重複なら別々の新しい id になる（最初のものは元のまま）', () => {
    const d = normalizeData({
      ...base(),
      sessions: [
        { id: 'a', date: '2026-11-20', entries: [] },
        { id: 'a', date: '2026-11-21', entries: [] },
        { date: '2026-11-22', entries: [] },
        { id: '', date: '2026-11-23', entries: [] },
        { id: 5, date: '2026-11-24', entries: [] },
      ],
    })
    const ids = d?.sessions.map(s => s.id) ?? []
    expect(ids[0]).toBe('a')
    expect(ids.every(i => typeof i === 'string' && i !== '')).toBe(true)
    expect(new Set(ids).size).toBe(5)
  })
  it('bodyGoal は4つの値のみ残し、それ以外は undefined にする', () => {
    for (const g of ['gain', 'maintain', 'cut', 'off'] as const) {
      expect(normalizeData({ ...base(), bodyGoal: g })?.bodyGoal).toBe(g)
    }
    expect(normalizeData({ ...base(), bodyGoal: 'bulk' })?.bodyGoal).toBeUndefined()
    expect(normalizeData({ ...base(), bodyGoal: 3 })?.bodyGoal).toBeUndefined()
    expect(normalizeData({ ...base() })?.bodyGoal).toBeUndefined()
  })

  it('form3d は boolean のみ残し、それ以外は undefined にする', () => {
    expect(normalizeData({ ...base(), form3d: true })?.form3d).toBe(true)
    expect(normalizeData({ ...base(), form3d: false })?.form3d).toBe(false)
    expect(normalizeData({ ...base(), form3d: 'yes' })?.form3d).toBeUndefined()
    expect(normalizeData({ ...base(), form3d: 1 })?.form3d).toBeUndefined()
    expect(normalizeData({ ...base() })?.form3d).toBeUndefined()
  })
})

describe('normalizeData（自分の基準 formBaselines）', () => {
  const v2 = (o: Record<string, unknown> = {}) => ({
    version: 2, key: 'squat', savedAt: '2026-11-20', weight: 60, repCount: 4,
    stats: { kneeFlexionBottom: { med: 110, mad: 4 }, romDeg: { med: 100, mad: 2 } },
    conditions: { source: 'live', view: 'side', phiDeg: 5, side: 'left', segLen: 0.4 },
    belowGeneral: ['shallow'], ...o,
  })

  it('formBaselines が無ければ、キー自体を持たない', () => {
    expect(normalizeData({ ...base() })).not.toHaveProperty('formBaselines')
  })

  it('旧形式（1 レップ）を新形式（legacy）に読み替える。squat は kneeFlexionBottom を 180 − minAngle で補う', () => {
    const d = normalizeData({
      ...base(),
      formBaselines: { squat: { romDeg: 100, minAngle: 70, maxAngle: 170, trunkLeanMax: 40, savedAt: '2026-10-01' } },
    })
    expect(d?.formBaselines?.squat).toEqual({
      version: 2, key: 'squat', savedAt: '2026-10-01', weight: 0, repCount: 1, legacy: true, belowGeneral: [],
      stats: {
        romDeg: { med: 100, mad: 0 }, minAngle: { med: 70, mad: 0 }, maxAngle: { med: 170, mad: 0 },
        trunkLeanMax: { med: 40, mad: 0 }, kneeFlexionBottom: { med: 110, mad: 0 },
      },
      conditions: { source: 'live', view: 'unknown' },
    })
  })

  it('squat・bss 以外の旧形式には kneeFlexionBottom を補わない。trunkLeanMax が無ければ入れない', () => {
    const d = normalizeData({
      ...base(),
      formBaselines: { bench: { romDeg: 80, minAngle: 60, maxAngle: 140, savedAt: '2026-10-01' }, bss: { romDeg: 100, minAngle: 80, maxAngle: 170, savedAt: '2026-10-02' } },
    })
    expect(d?.formBaselines?.bench?.stats).toEqual({ romDeg: { med: 80, mad: 0 }, minAngle: { med: 60, mad: 0 }, maxAngle: { med: 140, mad: 0 } })
    expect(d?.formBaselines?.bss?.stats.kneeFlexionBottom).toEqual({ med: 100, mad: 0 })
  })

  it('旧形式で romDeg・minAngle・maxAngle が数値でないもの、種目キーでないキーの旧形式は捨てる', () => {
    const d = normalizeData({
      ...base(),
      formBaselines: {
        squat: { romDeg: '100', minAngle: 70, maxAngle: 170 },
        bench: { romDeg: 80, minAngle: Number.NaN, maxAngle: 140 },
        curl: null,
        someExerciseId: { romDeg: 80, minAngle: 60, maxAngle: 140, savedAt: '2026-10-01' },
        rdl: { romDeg: 80, minAngle: 60, maxAngle: 140, savedAt: '2026-10-01' },
      },
    })
    expect(Object.keys(d?.formBaselines ?? {})).toEqual(['rdl'])
    expect(d?.formBaselines?.rdl?.legacy).toBe(true)
  })

  it('新形式（version 2）は、キーが ex.id でもそのまま読める', () => {
    const d = normalizeData({ ...base(), formBaselines: { abc123: v2() } })
    const b = d?.formBaselines?.abc123
    expect(b).toMatchObject({
      version: 2, key: 'squat', weight: 60, repCount: 4, belowGeneral: ['shallow'],
      stats: { kneeFlexionBottom: { med: 110, mad: 4 }, romDeg: { med: 100, mad: 2 } },
      conditions: { source: 'live', view: 'side', phiDeg: 5, side: 'left', segLen: 0.4 },
    })
    expect(b?.legacy).toBeUndefined()
  })

  it('新形式の壊れた値は捨てる：壊れた指標だけ落とし、使える指標が無い・種目キーが違う・形が違う基準は丸ごと捨てる', () => {
    const d = normalizeData({
      ...base(),
      formBaselines: {
        a: v2({ stats: { kneeFlexionBottom: { med: 'x', mad: 1 }, romDeg: { med: 100, mad: 2 }, minAngle: { med: 70, mad: -1 } } }),
        b: v2({ stats: { kneeFlexionBottom: { med: Number.NaN, mad: 1 } } }),
        c: v2({ key: 'deadlift' }),
        d: v2({ stats: null }),
        e: v2({ conditions: 'side' }),
        f: 'broken',
        g: v2({ weight: -5, repCount: 0, belowGeneral: ['shallow', 3], conditions: { source: 'x', view: 'diagonal', side: 'up', phiDeg: 'a', segLen: -1 } }),
      },
    })
    expect(Object.keys(d?.formBaselines ?? {}).sort()).toEqual(['a', 'g'])
    expect(d?.formBaselines?.a?.stats).toEqual({ romDeg: { med: 100, mad: 2 } })
    expect(d?.formBaselines?.g).toMatchObject({
      weight: 0, repCount: 1, belowGeneral: ['shallow'], conditions: { source: 'live', view: 'unknown' },
    })
    expect(d?.formBaselines?.g?.conditions).toEqual({ source: 'live', view: 'unknown' })
  })

  it('formBaselines がオブジェクトでなければ undefined', () => {
    expect(normalizeData({ ...base(), formBaselines: [1, 2] })?.formBaselines).toBeUndefined()
    expect(normalizeData({ ...base(), formBaselines: 'x' })?.formBaselines).toBeUndefined()
  })
})


describe('loadData（壊れたデータの退避）', () => {
  const CORRUPT = 'workout-app:data-corrupt'
  const store = new Map<string, string>()
  beforeEach(() => {
    store.clear()
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    })
  })
  afterEach(() => vi.unstubAllGlobals())

  it('壊れた JSON は退避して初期データを返す', () => {
    store.set('workout-app:data', '{broken')
    expect(loadData().sessions).toEqual([])
    expect(store.get(CORRUPT)).toBe('{broken')
  })
  it('version が無いデータも退避する', () => {
    const raw = JSON.stringify({ exercises: [], sessions: [{ id: 'a', date: '2026-11-20', entries: [] }] })
    store.set('workout-app:data', raw)
    loadData()
    expect(store.get(CORRUPT)).toBe(raw)
  })
  it('既に退避があれば上書きしない', () => {
    store.set(CORRUPT, 'first')
    store.set('workout-app:data', '{second')
    loadData()
    expect(store.get(CORRUPT)).toBe('first')
  })
  it('正常なデータ・空のデータでは退避しない', () => {
    store.set('workout-app:data', JSON.stringify(defaultData()))
    loadData()
    store.delete('workout-app:data')
    loadData()
    expect(store.has(CORRUPT)).toBe(false)
  })
})

describe('normalizeData（分割法のメニュー）', () => {
  const withPlan = (splitPlan: unknown, exIds = ['a', 'b']) =>
    normalizeData({
      ...base(),
      exercises: exIds.map(id => ({ id, name: id, primary: ['胸'] })),
      splitPlan,
    })
  const day = (extra: Record<string, unknown> = {}) => ({ id: 'd1', kind: 'full', items: [{ exerciseId: 'a', sets: 3 }], ...extra })

  it('splitPlan のない古いデータはそのまま読め、キーも持たない', () => {
    const d = normalizeData(base())
    expect(d).toBeDefined()
    expect('splitPlan' in (d ?? {})).toBe(false)
    expect(normalizeData({ ...base(), splitPlan: undefined })?.splitPlan).toBeUndefined()
  })
  it('正しいメニューはそのまま残る', () => {
    const plan = { type: 'upper_lower', minutes: 75, focus: ['胸'], allocatedWeek: '2026-11-30', days: [day({ weekday: 1 })] }
    expect(withPlan(plan)?.splitPlan).toEqual(plan)
  })
  it('オブジェクトでない・知らない type・days が配列でないメニューは捨てる', () => {
    expect(withPlan('x')?.splitPlan).toBeUndefined()
    expect(withPlan([day()])?.splitPlan).toBeUndefined()
    expect(withPlan({ type: 'ほげ', days: [day()] })?.splitPlan).toBeUndefined()
    expect(withPlan({ type: 'full', days: 'x' })?.splitPlan).toBeUndefined()
  })
  it('previousSplitPlan も同じ補正を通り、ないか壊れていればキーを持たない', () => {
    const plan = { type: 'full', days: [day()] }
    const ok = normalizeData({ ...base(), exercises: [{ id: 'a', name: 'a', primary: ['胸'] }], previousSplitPlan: plan })
    expect(ok?.previousSplitPlan?.days[0].items).toEqual([{ exerciseId: 'a', sets: 3 }])
    expect('previousSplitPlan' in (normalizeData(base()) ?? {})).toBe(false)
    expect('previousSplitPlan' in (normalizeData({ ...base(), previousSplitPlan: 'x' }) ?? {})).toBe(false)
  })
  it('知らない kind の日は捨て、日が0になれば splitPlan ごと消える', () => {
    const d = withPlan({ type: 'full', days: [day({ kind: 'ほげ' }), day({ id: 'd2' })] })
    expect(d?.splitPlan?.days.map(x => x.id)).toEqual(['d2'])
    const none = withPlan({ type: 'full', days: [day({ kind: 'ほげ' }), null] })
    expect(none?.splitPlan).toBeUndefined()
    expect(normalizeData({ ...base(), exercises: [], splitPlan: { type: 'full', days: [] } })?.splitPlan).toBeUndefined()
  })
  it('消した種目（exercises にない exerciseId）と同じ日の重複はメニューから外す', () => {
    const d = withPlan({ type: 'full', days: [day({ items: [{ exerciseId: 'a', sets: 3 }, { exerciseId: 'gone', sets: 3 }, { exerciseId: 'a', sets: 4 }, { exerciseId: 'b', sets: 2 }] })] })
    expect(d?.splitPlan?.days[0].items).toEqual([{ exerciseId: 'a', sets: 3 }, { exerciseId: 'b', sets: 2 }])
  })
  it('範囲外のセット数は 1〜5 に収め、小数は丸め、数でなければ 2 にする', () => {
    const items = [
      { exerciseId: 'a', sets: 99 }, { exerciseId: 'b', sets: 0 }, { exerciseId: 'a2', sets: 2.6 }, { exerciseId: 'a3', sets: 'x' },
    ]
    const d = withPlan({ type: 'full', days: [day({ items })] }, ['a', 'b', 'a2', 'a3'])
    expect(d?.splitPlan?.days[0].items.map(i => i.sets)).toEqual([5, 1, 3, 2])
  })
  it('weekday は 0〜6 の整数以外を削除し、重複は2つ目以降を削除。id の重複・欠けは振り直す', () => {
    const d = withPlan({
      type: 'full',
      days: [day({ weekday: 1 }), day({ weekday: 1 }), day({ id: 'd3', weekday: 9 }), day({ id: '', weekday: 2.5 })],
    })
    const days = d?.splitPlan?.days ?? []
    expect(days.map(x => x.weekday)).toEqual([1, undefined, undefined, undefined])
    expect(new Set(days.map(x => x.id)).size).toBe(4)
    expect(days.every(x => typeof x.id === 'string' && x.id !== '')).toBe(true)
  })
  it('minutes・focus・allocatedWeek は型が違えば削除し、focus は知らない筋肉を捨てる', () => {
    const bad = withPlan({ type: 'full', days: [day()], minutes: 'x', focus: 'x', allocatedWeek: 5 })?.splitPlan
    expect(bad).toEqual({ type: 'full', days: [day()] })
    const f = withPlan({ type: 'full', days: [day()], minutes: -5, focus: ['胸', 'ほげ', '胸', 3], allocatedWeek: 'きのう' })?.splitPlan
    expect(f?.focus).toEqual(['胸'])
    expect(f?.minutes).toBeUndefined()
    expect(f?.allocatedWeek).toBeUndefined()
  })
  it('記録の splitDayId：文字列は残し、それ以外は外す（記録そのものは残す）', () => {
    const d = normalizeData({
      ...base(),
      sessions: [{ id: 's', date: '2026-11-20', entries: [
        { exerciseId: 'a', sets: [], splitDayId: 'd1' }, { exerciseId: 'b', sets: [], splitDayId: 5 }, { exerciseId: 'c', sets: [], splitDayId: '' },
      ] }],
    })
    const es = d?.sessions[0].entries ?? []
    expect(es.map(e => e.splitDayId)).toEqual(['d1', undefined, undefined])
    expect(es.every(e => !('splitDayId' in e) || typeof e.splitDayId === 'string')).toBe(true)
  })
})

describe('normalizeData（メニューの手動印・今日はメニューを使わない印）', () => {
  const plan = (item: Record<string, unknown>) => ({
    type: 'full', days: [{ id: 'a', kind: 'full', items: [{ exerciseId: 'x', sets: 3, ...item }] }],
  })
  const withEx = (extra: Record<string, unknown>) => ({ ...base(), exercises: [{ id: 'x', name: 'テスト' }], ...extra })

  it('manual は true のときだけ残す', () => {
    expect(normalizeData(withEx({ splitPlan: plan({ manual: true }) }))?.splitPlan?.days[0].items[0]).toEqual({ exerciseId: 'x', sets: 3, manual: true })
    for (const m of [false, 'yes', 1, null]) {
      expect(normalizeData(withEx({ splitPlan: plan({ manual: m }) }))?.splitPlan?.days[0].items[0]).toEqual({ exerciseId: 'x', sets: 3 })
    }
  })
  it('session.noPlan は true のときだけ残す', () => {
    const s = (noPlan: unknown) => normalizeData({ ...base(), sessions: [{ id: 'a', date: '2026-11-20', entries: [], noPlan }] })?.sessions[0]
    expect(s(true)?.noPlan).toBe(true)
    expect(s(false)).not.toHaveProperty('noPlan')
    expect(s('x')).not.toHaveProperty('noPlan')
  })
})

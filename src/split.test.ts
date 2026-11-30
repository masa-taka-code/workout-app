import { describe, expect, it } from 'vitest'
import { CATALOG, catalogToExercise } from './catalog'
import { SESSION_CAP, WEEKLY_MAX, WEEKLY_MIN } from './logic'
import {
  allocateSets, assignWeekdays, baseSetsFor, buildSplitPlan, dayForDate, dayMuscles, estimateMinutes, MAX_SETS_PER_EX,
  maxItemsForMinutes, MIN_SETS_PER_EX, muscleFrequency, nextSplitDay, projectedVolume, reallocate, selectExercises,
  splitOptions, suggestLongerMinutes, withReallocatedPlan,
} from './split'
import { defaultData } from './storage'
import type { AppData, Exercise, Muscle, Session, SplitDayKind, SplitPlan } from './types'
import { MUSCLES } from './types'

const TODAY = '2026-11-30' // 月曜
const defaults = () => defaultData().exercises
/** カタログの全種目を登録済みにした種目一覧（種目が足りる状況） */
const rich = (): Exercise[] => CATALOG.map((c, i) => ({ id: `c${i}`, ...catalogToExercise(c) }))
const patternOf = (ex: Exercise) => CATALOG.find(c => c.name === ex.name)?.pattern
const compoundOf = (ex: Exercise) => CATALOG.find(c => c.name === ex.name)?.compound
const ALL_OPTIONS = [2, 3, 4, 5, 6].flatMap(n => splitOptions(n).map(o => ({ n, ...o })))

describe('分割の案', () => {
  it('2〜6回のすべての案で、各筋肉の週の回数が2以上', () => {
    for (const o of ALL_OPTIONS) {
      const f = muscleFrequency(o.kinds)
      for (const m of MUSCLES) expect(f[m] ?? 0, `${o.n}回 ${o.type} ${m}`).toBeGreaterThanOrEqual(2)
      expect(o.kinds).toHaveLength(o.n)
    }
  })
  it('1・7・0・小数・NaN は空配列', () => {
    for (const n of [1, 7, 0, 2.5, NaN, -3, Infinity]) expect(splitOptions(n)).toEqual([])
  })
  it('各回数でおすすめが1つだけで、先頭にある', () => {
    for (const n of [2, 3, 4, 5, 6]) {
      const opts = splitOptions(n)
      expect(opts.filter(o => o.recommended)).toHaveLength(1)
      expect(opts[0].recommended).toBe(true)
    }
  })
  it('返した配列を書き換えても次の呼び出しに影響しない', () => {
    splitOptions(4)[0].kinds.push('full')
    expect(splitOptions(4)[0].kinds).toHaveLength(4)
  })
  it('日の種類ごとの筋肉：全身は12すべて、押す日に背中はない、脚の日と下半身は同じ', () => {
    expect(dayMuscles('full')).toEqual(MUSCLES)
    expect(dayMuscles('push')).not.toContain('背中')
    expect(dayMuscles('legs')).toEqual(dayMuscles('lower'))
  })
  it('muscleFrequency：上下×2 なら胸は2回、全身×3 なら3回', () => {
    expect(muscleFrequency(['upper', 'lower', 'upper', 'lower']).胸).toBe(2)
    expect(muscleFrequency(['full', 'full', 'full']).胸).toBe(3)
    expect(muscleFrequency(['upper', 'upper']).大腿四頭筋).toBeUndefined()
  })
})

describe('曜日の割り当て', () => {
  const UL: SplitDayKind[] = ['upper', 'lower', 'upper', 'lower']
  it('上下×2 を 月・火・木・金 に → 上・下・上・下になり、連日にならない', () => {
    const r = assignWeekdays(UL, [1, 2, 4, 5])
    expect(r).toEqual({ weekdays: [1, 2, 4, 5], backToBack: false })
  })
  it('並びを入れ替えて連日を避ける（上・上・下・下 → 上・下・上・下の曜日にする）', () => {
    const r = assignWeekdays(['upper', 'upper', 'lower', 'lower'], [1, 2, 4, 5])
    expect(r?.backToBack).toBe(false)
    expect(r?.weekdays).toEqual([1, 4, 2, 5])
  })
  it('全身×3 を 月・火・水 に → 連日しか作れないので割り当ては返り、注意フラグが立つ', () => {
    const r = assignWeekdays(['full', 'full', 'full'], [1, 2, 3])
    expect(r).toEqual({ weekdays: [1, 2, 3], backToBack: true })
  })
  it('曜日の数と日の数が違えば undefined', () => {
    expect(assignWeekdays(UL, [1, 3])).toBeUndefined()
    expect(assignWeekdays(['full', 'full'], [1, 3, 5])).toBeUndefined()
  })
  it('重複・順不同の days を受け付ける（[3,1,1] は [1,3] として扱う）', () => {
    expect(assignWeekdays(['full', 'full'], [3, 1, 1])).toEqual({ weekdays: [1, 3], backToBack: false })
    expect(assignWeekdays(['full', 'full', 'full'], [3, 1, 1])).toBeUndefined() // 重複を除くと2つ
  })
  it('日曜（0）をまたぐ週の間隔（土→日）も数える', () => {
    // 土(6)と日(0)は連日。月〜土でも 0 と 6 の組は連日
    expect(assignWeekdays(['full', 'full'], [6, 0])?.backToBack).toBe(true)
    expect(assignWeekdays(['full', 'full'], [0, 3])?.backToBack).toBe(false)
  })
})

describe('種目選び', () => {
  it('登録済みの種目が先に選ばれ、足りない枠だけカタログの候補が返る', () => {
    const own = defaults()
    const r = selectExercises(['lower'], own, CATALOG)
    const names = r.days[0].map(id => own.find(e => e.id === id)?.name)
    expect(names).toEqual(expect.arrayContaining(['スクワット', 'ルーマニアンデッドリフト', 'カーフレイズ']))
    // 膝を曲げる・腹筋の枠は登録済みになく、カタログの候補が返る（登録済みの名前は候補にしない）
    const slots = r.missing.map(m => m.slot)
    expect(slots).toContain('knee_flexion')
    expect(slots).toContain('trunk')
    for (const m of r.missing) {
      expect(m.candidates.length).toBeGreaterThan(0)
      for (const c of m.candidates) expect(own.some(e => e.name === c.name)).toBe(false)
    }
  })
  it('同じ日に同じ型の種目が2つ入らない', () => {
    const own = rich()
    for (const o of ALL_OPTIONS) {
      const r = selectExercises(o.kinds, own, CATALOG)
      r.days.forEach(ids => {
        const pats = ids.map(id => patternOf(own.find(e => e.id === id)!))
        expect(new Set(pats).size).toBe(pats.length)
        expect(new Set(ids).size).toBe(ids.length)
      })
    }
  })
  it('上下×2 で、型の違う種目があれば1回目と2回目で背中の種目が違う', () => {
    const own = rich()
    const r = selectExercises(['upper', 'upper'], own, CATALOG, { maxItems: 3 })
    const back = (ids: string[]) => ids.map(id => own.find(e => e.id === id)!).find(e => e.primary.includes('背中'))?.name
    expect(back(r.days[0])).toBeTruthy()
    expect(back(r.days[0])).not.toBe(back(r.days[1]))
  })
  it('自作の種目（カタログにない、型が不明）でも主働筋が合えば選ばれる', () => {
    const custom: Exercise = {
      id: 'mine', name: '自作ペックマシン', part: '胸', repMin: 8, repMax: 12, increment: 2.5, sets: 3, targetRir: 1,
      primary: ['胸'], secondary: [],
    }
    const r = selectExercises(['push'], [custom], CATALOG)
    expect(r.days[0]).toEqual(['mine'])
    expect(r.missing.every(m => m.muscle !== '胸' || m.slot === 'chest_fly')).toBe(true)
  })
  it('多関節が単関節より前に並ぶ', () => {
    const own = rich()
    for (const kind of ['upper', 'lower', 'full', 'push', 'pull'] as SplitDayKind[]) {
      const flags = selectExercises([kind], own, CATALOG).days[0].map(id => !!compoundOf(own.find(e => e.id === id)!))
      expect(flags).toEqual([...flags].sort((a, b) => Number(b) - Number(a)))
    }
  })
  it('maxItems で絞るとき、重点の筋肉の枠が先に残る', () => {
    const own = rich()
    const r = selectExercises(['lower'], own, CATALOG, { maxItems: 1, focus: ['ふくらはぎ'] })
    expect(r.days[0].map(id => own.find(e => e.id === id)?.primary)).toEqual([['ふくらはぎ']])
  })
  it('時間から決まる種目数は 4〜8 の範囲', () => {
    expect(maxItemsForMinutes(60, 120)).toBe(6)
    expect(maxItemsForMinutes(40, 120)).toBe(4) // 合計セット数が足りていれば下限は4
    expect(maxItemsForMinutes(300, 60)).toBe(8)
    expect(maxItemsForMinutes(300, 60)).toBe(8)
    expect(maxItemsForMinutes(undefined, 120)).toBe(8)
  })
  it('時間が短くて合計セット数が足りないときは、種目数の下限を下げる（最低2）', () => {
    // 20分・休憩120秒 → 合計3セットしか入らない
    expect(maxItemsForMinutes(20, 120)).toBe(2)
    // 25分・休憩120秒 → 5セット → 2種目×2セット
    expect(maxItemsForMinutes(25, 120)).toBe(2)
    // 30分・休憩120秒 → 7セット → 3種目×2セット
    expect(maxItemsForMinutes(30, 120)).toBe(3)
    // 35分・休憩120秒 → 9セット → 4種目
    expect(maxItemsForMinutes(35, 120)).toBe(4)
    expect(maxItemsForMinutes(10, 120)).toBe(2)
  })
})

describe('セット数の割り振り', () => {
  const alloc = (kinds: SplitDayKind[], exs: Exercise[], targets: AppData['weeklyTargets'], minutes?: number, focus?: Muscle[], maxItems = 8) => {
    const sel = selectExercises(kinds, exs, CATALOG, { maxItems, focus })
    return {
      sel, r: allocateSets(kinds.map((kind, i) => ({ kind, exerciseIds: sel.days[i] })), exs, targets, { restSeconds: 120, minutes, focus }),
    }
  }
  const allTargets = (n: number) => Object.fromEntries(MUSCLES.map(m => [m, n])) as AppData['weeklyTargets']

  it('どの日のどの筋肉も SESSION_CAP 以下（補助筋の 0.5 を含む）、どの筋肉も WEEKLY_MAX 以下', () => {
    for (const exs of [defaults(), rich()]) {
      for (const o of ALL_OPTIONS) {
        const { r } = alloc(o.kinds, exs, allTargets(WEEKLY_MAX))
        const byId = new Map(exs.map(e => [e.id, e]))
        r.items.forEach(day => {
          const vol: Partial<Record<Muscle, number>> = {}
          for (const it of day) {
            const ex = byId.get(it.exerciseId)!
            for (const m of ex.primary) vol[m] = (vol[m] ?? 0) + it.sets
            for (const m of ex.secondary) vol[m] = (vol[m] ?? 0) + it.sets * 0.5
          }
          for (const m of MUSCLES) expect(vol[m] ?? 0, `${o.type} ${m}`).toBeLessThanOrEqual(SESSION_CAP)
        })
        for (const m of MUSCLES) expect(r.projected[m] ?? 0, `${o.type} ${m}`).toBeLessThanOrEqual(WEEKLY_MAX)
        expect(r.over).toEqual([])
      }
    }
  })
  it('臀筋（スクワット＋ルーマニアンデッドリフト）が週の上限 20 を超えない。届かない筋肉は不足として返る', () => {
    const { r } = alloc(['upper', 'lower', 'upper', 'lower'], defaults(), allTargets(WEEKLY_MAX))
    expect(r.projected.臀筋).toBeLessThanOrEqual(WEEKLY_MAX)
    expect(r.over).not.toContain('臀筋')
    // 臀筋が上限に達するので、スクワットを増やしたい大腿四頭筋のほうが先に止まる
    expect(r.shortfalls.map(s => s.muscle)).toContain('大腿四頭筋')
  })
  it('週目標 10 / 15 / 20 で、時間の上限なしなら不足が0（種目が足りるとき）', () => {
    // 補助筋の 0.5 も週の上限に数えるので、20 にできるのは他の種目の補助になりにくい筋肉（他は 10）
    const isolated: Muscle[] = ['ふくらはぎ', '腹筋', '肩側部']
    const cases = [
      allTargets(10), allTargets(15),
      Object.fromEntries(MUSCLES.map(m => [m, isolated.includes(m) ? 20 : 10])) as AppData['weeklyTargets'],
    ]
    for (const t of cases) {
      const { r } = alloc(['full', 'full', 'full', 'full'], rich(), t, undefined, undefined, 14)
      // 不足が残るのは、週の上限（WEEKLY_MAX）に達した筋肉が補助筋として邪魔をしているときだけ（上限を超えて埋めない）
      if (r.shortfalls.length > 0) expect(MUSCLES.some(m => (r.projected[m] ?? 0) >= WEEKLY_MAX - 1e-9), JSON.stringify(t)).toBe(true)
      const short = new Set(r.shortfalls.map(x => x.muscle))
      for (const m of MUSCLES) if (!short.has(m)) expect(r.projected[m] ?? 0).toBeGreaterThanOrEqual(t[m] ?? 0)
    }
  })
  it('週目標20で、週1回しか配らない筋肉がある構成 → 1日10セットまでしか入らず不足として返る', () => {
    const exs = rich().filter(e => ['ベンチプレス', 'ダンベルフライ', 'スクワット'].includes(e.name))
    const bench = exs.find(e => e.name === 'ベンチプレス')!
    const fly = exs.find(e => e.name === 'ダンベルフライ')!
    const squat = exs.find(e => e.name === 'スクワット')!
    const r = allocateSets(
      [{ kind: 'upper', exerciseIds: [bench.id, fly.id] }, { kind: 'lower', exerciseIds: [squat.id] }],
      exs, { 胸: 20 }, { restSeconds: 120 },
    )
    const chest = r.shortfalls.find(s => s.muscle === '胸')
    expect(chest).toMatchObject({ target: 20, projected: 10 })
  })
  it('時間の上限60分・週2回の全身 → 見込みの時間が60分以下で、不足が返る。重点の筋肉が先に埋まる', () => {
    const data = defaultData()
    const run = (focus?: Muscle[]) => buildSplitPlan(data, CATALOG, TODAY, { type: 'full', kinds: ['full', 'full'], minutes: 60, focus })
    const plain = run()
    for (const m of plain.dayMinutes) expect(m).toBeLessThanOrEqual(60)
    expect(plain.shortfalls.length).toBeGreaterThan(0)
    expect(plain.projected.ふくらはぎ ?? 0).toBeLessThan(WEEKLY_MIN)
    const focused = run(['ふくらはぎ'])
    for (const m of focused.dayMinutes) expect(m).toBeLessThanOrEqual(60)
    expect(focused.projected.ふくらはぎ ?? 0).toBeGreaterThanOrEqual(WEEKLY_MIN)
    expect(focused.plan.focus).toEqual(['ふくらはぎ'])
  })
  it('種目のセット数は 2〜5 の範囲', () => {
    for (const exs of [defaults(), rich()]) {
      for (const o of ALL_OPTIONS) {
        const { r } = alloc(o.kinds, exs, allTargets(15), 60)
        for (const day of r.items) for (const it of day) {
          expect(it.sets).toBeGreaterThanOrEqual(MIN_SETS_PER_EX)
          expect(it.sets).toBeLessThanOrEqual(MAX_SETS_PER_EX)
        }
      }
    }
  })
  it('同じ入力で同じ結果（決まった順）', () => {
    const a = alloc(['upper', 'lower', 'upper', 'lower'], rich(), allTargets(15), 75)
    const b = alloc(['upper', 'lower', 'upper', 'lower'], rich(), allTargets(15), 75)
    expect(a).toEqual(b)
  })
  it('週目標が未設定の筋肉は WEEKLY_MIN（weeklyTarget と同じ）として扱う', () => {
    const { r } = alloc(['full', 'full'], defaults(), {})
    for (const s of r.shortfalls) expect(s.target).toBe(WEEKLY_MIN)
    expect(r.projected.胸 ?? 0).toBeGreaterThanOrEqual(WEEKLY_MIN)
  })
  it('その筋肉の種目が1つもない → 不足として返り、例外を出さない', () => {
    const { r } = alloc(['full', 'full'], defaults(), {})
    expect(r.shortfalls.find(s => s.muscle === '腹筋')).toEqual({ muscle: '腹筋', target: WEEKLY_MIN, projected: 0 })
    expect(() => allocateSets([{ kind: 'full', exerciseIds: ['ない'] }], [], {}, { restSeconds: 120 })).not.toThrow()
    expect(allocateSets([], [], {}, { restSeconds: 120 }).shortfalls).toHaveLength(MUSCLES.length)
  })
  it('時間の上限を外すと、同じ構成で上限ありより多く割り振れる', () => {
    const limited = alloc(['full', 'full'], rich(), allTargets(12), 60).r
    const free = alloc(['full', 'full'], rich(), allTargets(12)).r
    const total = (x: typeof free) => x.items.flat().reduce((a, i) => a + i.sets, 0)
    expect(total(free)).toBeGreaterThan(total(limited))
  })
})

describe('見込みの量・時間', () => {
  it('estimateMinutes：ウォームアップ10分 + セット数 ×（40秒 + 休憩）', () => {
    expect(estimateMinutes([{ exerciseId: 'a', sets: 10 }, { exerciseId: 'b', sets: 8 }], 120)).toBe(58)
    expect(estimateMinutes([], 120)).toBe(10)
  })
  it('projectedVolume：主働筋1・補助筋0.5。登録のない種目は数えない', () => {
    const ex = defaults()
    const bench = ex.find(e => e.name === 'ベンチプレス')!
    const plan: SplitPlan = {
      type: 'full', days: [{ id: 'd1', kind: 'full', items: [{ exerciseId: bench.id, sets: 4 }, { exerciseId: 'gone', sets: 5 }] }],
    }
    expect(projectedVolume(plan, ex)).toEqual({ 胸: 4, 上腕三頭筋: 2, 肩前部: 2 })
  })
})

describe('回し方（順番）', () => {
  const plan = (): SplitPlan => ({
    type: 'upper_lower',
    days: [
      { id: 'a', kind: 'upper', weekday: 1, items: [{ exerciseId: 'x', sets: 3 }] },
      { id: 'b', kind: 'lower', weekday: 4, items: [{ exerciseId: 'y', sets: 3 }] },
      { id: 'c', kind: 'upper', items: [{ exerciseId: 'z', sets: 3 }] },
    ],
  })
  /** x・y・z を登録済みにしたデータ（種目のない日は順番で飛ばすため、登録済みの種目が必要） */
  const exs = (): Exercise[] => defaultData().exercises.slice(0, 3).map((e, i) => ({ ...e, id: ['x', 'y', 'z'][i] }))
  const sess = (date: string, dayId: string | undefined, done = true): Session => ({
    id: date, date, entries: [{ exerciseId: 'x', splitDayId: dayId, sets: [{ weight: 50, reps: 8, done }] }],
  })
  const withData = (sessions: Session[], p: SplitPlan | null = plan()): AppData => ({ ...defaultData(), exercises: exs(), ...(p ? { splitPlan: p } : {}), sessions })

  it('メニューがなければ undefined、記録がなければ最初の日', () => {
    expect(nextSplitDay(withData([], null), TODAY)).toBeUndefined()
    expect(nextSplitDay(withData([]), TODAY)?.id).toBe('a')
  })
  it('最後にメニューから行った日の次になり、最後の日の次は最初に戻る', () => {
    expect(nextSplitDay(withData([sess('2026-11-25', 'a')]), TODAY)?.id).toBe('b')
    expect(nextSplitDay(withData([sess('2026-11-25', 'a'), sess('2026-11-27', 'b')]), TODAY)?.id).toBe('c')
    expect(nextSplitDay(withData([sess('2026-11-27', 'c')]), TODAY)?.id).toBe('a')
  })
  it('日付の新しいほうを見る（記録の並びに依存しない）', () => {
    expect(nextSplitDay(withData([sess('2026-11-27', 'b'), sess('2026-11-25', 'a')]), TODAY)?.id).toBe('c')
  })
  it('完了セットのない記録・印のない記録（手で組んだ日）・今日の記録は無視する', () => {
    expect(nextSplitDay(withData([sess('2026-11-25', 'a'), sess('2026-11-27', 'b', false)]), TODAY)?.id).toBe('b')
    expect(nextSplitDay(withData([sess('2026-11-25', 'a'), sess('2026-11-27', undefined)]), TODAY)?.id).toBe('b')
    expect(nextSplitDay(withData([sess('2026-11-25', 'a'), sess(TODAY, 'b')]), TODAY)?.id).toBe('b')
  })
  it('記録を消せば自然に戻る／メニューにない日の印は最初の日から', () => {
    expect(nextSplitDay(withData([sess('2026-11-27', 'b')], plan()), TODAY)?.id).toBe('c')
    expect(nextSplitDay(withData([]), TODAY)?.id).toBe('a')
    expect(nextSplitDay(withData([sess('2026-11-27', 'zzz')]), TODAY)?.id).toBe('a')
  })
  it('種目が1つもない日は飛ばす（登録されていない種目だけの日も）。全部空なら undefined', () => {
    const p: SplitPlan = {
      type: 'upper_lower',
      days: [
        { id: 'a', kind: 'upper', items: [{ exerciseId: 'x', sets: 3 }] },
        { id: 'b', kind: 'lower', items: [] },
        { id: 'c', kind: 'upper', items: [{ exerciseId: 'gone', sets: 3 }] },
        { id: 'd', kind: 'lower', items: [{ exerciseId: 'y', sets: 3 }] },
      ],
    }
    expect(nextSplitDay(withData([sess('2026-11-25', 'a')], p), TODAY)?.id).toBe('d')
    expect(nextSplitDay(withData([sess('2026-11-25', 'd')], p), TODAY)?.id).toBe('a')
    expect(nextSplitDay(withData([], p), TODAY)?.id).toBe('a')
    // 空の日の記録があっても（種目を消した場合など）順番は進む
    expect(nextSplitDay(withData([sess('2026-11-25', 'b')], p), TODAY)?.id).toBe('d')
    const allEmpty: SplitPlan = { ...p, days: p.days.map(d => ({ ...d, items: [] })) }
    expect(nextSplitDay(withData([], allEmpty), TODAY)).toBeUndefined()
  })
  it('dayForDate：その曜日の予定の日を返す。予定のない曜日は undefined', () => {
    expect(dayForDate(plan(), '2026-11-30')?.id).toBe('a') // 月曜
    expect(dayForDate(plan(), '2026-12-03')?.id).toBe('b') // 木曜
    expect(dayForDate(plan(), '2026-12-01')).toBeUndefined()
  })
  it('baseSetsFor：メニューの日のセット数。なければ undefined', () => {
    expect(baseSetsFor(plan(), 'a', 'x')).toBe(3)
    expect(baseSetsFor(plan(), 'a', 'y')).toBeUndefined()
    expect(baseSetsFor(undefined, 'a', 'x')).toBeUndefined()
  })
})

describe('メニューを組む・週の初めの組み直し', () => {
  it('buildSplitPlan：曜日の割り当て・allocatedWeek・既定の時間を入れる。同じ入力で同じ結果', () => {
    const data = defaultData()
    const opt = { type: 'upper_lower' as const, kinds: ['upper', 'lower', 'upper', 'lower'] as SplitDayKind[], weekdays: [1, 2, 4, 5] }
    const r = buildSplitPlan(data, CATALOG, TODAY, opt)
    expect(r.plan.days.map(d => d.weekday)).toEqual([1, 2, 4, 5])
    expect(r.plan.allocatedWeek).toBe('2026-11-30')
    expect(r.plan.minutes).toBe(60)
    expect(r.backToBack).toBe(false)
    expect(new Set(r.plan.days.map(d => d.id)).size).toBe(4)
    expect(buildSplitPlan(data, CATALOG, TODAY, opt)).toEqual(r)
    // 曜日の数が違えば曜日なし
    expect(buildSplitPlan(data, CATALOG, TODAY, { ...opt, weekdays: [1, 3] }).plan.days[0].weekday).toBeUndefined()
  })
  const base = () => {
    const data = defaultData()
    const built = buildSplitPlan(data, CATALOG, '2026-11-23', { type: 'full', kinds: ['full', 'full'] }).plan
    return { data: { ...data, splitPlan: built }, plan: built }
  }
  it('reallocate：種目は変えず、セット数だけを変える', () => {
    const { data, plan } = base()
    const next = reallocate({ ...plan, minutes: 90 }, { ...data, weeklyTargets: { ...Object.fromEntries(MUSCLES.map(m => [m, 12])) } }, TODAY)
    expect(next.days.map(d => d.items.map(i => i.exerciseId))).toEqual(plan.days.map(d => d.items.map(i => i.exerciseId)))
    expect(next.days.map(d => d.items.map(i => i.sets))).not.toEqual(plan.days.map(d => d.items.map(i => i.sets)))
    expect(next.allocatedWeek).toBe('2026-11-30')
    expect(next.days.map(d => d.id)).toEqual(plan.days.map(d => d.id))
  })
  it('reallocate：同じ週には1回だけ動く（allocatedWeek）', () => {
    const { data, plan } = base()
    const once = reallocate(plan, data, TODAY)
    const bumped = { ...data, weeklyTargets: { ...Object.fromEntries(MUSCLES.map(m => [m, 14])) } }
    expect(reallocate(once, bumped, '2026-12-02')).toBe(once)
  })
  it('reallocate：消えた種目はメニューから外す', () => {
    const { data, plan } = base()
    const goneId = plan.days[0].items[0].exerciseId
    const next = reallocate(plan, { ...data, exercises: data.exercises.filter(e => e.id !== goneId) }, TODAY)
    for (const d of next.days) expect(d.items.some(i => i.exerciseId === goneId)).toBe(false)
  })
  it('withReallocatedPlan：メニューがなければそのまま返す', () => {
    const d = defaultData()
    expect(withReallocatedPlan(d, TODAY)).toBe(d)
    const { data } = base()
    expect(withReallocatedPlan(data, TODAY).splitPlan?.allocatedWeek).toBe('2026-11-30')
  })
})

describe('種目数の選び方と pinned（週0セットの筋肉を優先）', () => {
  const kinds3 = splitOptions(3)[0].kinds
  const withCalf = (): { data: AppData; calfId: string } => {
    const d = defaultData()
    const calf = CATALOG.find(c => c.name === 'カーフレイズ')!
    return { data: { ...d, exercises: [...d.exercises, { ...catalogToExercise(calf), id: 'calf' }] }, calfId: 'calf' }
  }
  const zeros = (r: ReturnType<typeof buildSplitPlan>) => r.shortfalls.filter(s => s.projected <= 1e-9).map(s => s.muscle)

  it('週3回・全身・60分で、カーフレイズを pinned にするとふくらはぎが0セットにならない', () => {
    const { data, calfId } = withCalf()
    const plain = buildSplitPlan(data, CATALOG, TODAY, { type: 'full', kinds: kinds3 })
    const pinned = buildSplitPlan(data, CATALOG, TODAY, { type: 'full', kinds: kinds3, pinned: [calfId] })
    expect(pinned.projected['ふくらはぎ'] ?? 0).toBeGreaterThan(0)
    expect(pinned.plan.days.every(d => d.items.some(i => i.exerciseId === calfId))).toBe(true)
    expect(zeros(pinned).length).toBeLessThanOrEqual(zeros(plain).length)
  })
  it('0セットの筋肉が減るほうの種目数が選ばれる（既定の10種目・週3回・全身で、ふくらはぎ以外が0にならない）', () => {
    const data = defaultData()
    const r = buildSplitPlan(data, CATALOG, TODAY, { type: 'full', kinds: kinds3 })
    // 登録済みにふくらはぎの種目がなくても、あるもの（腹筋以外）で0セットの数が最小になる案を選ぶ
    expect(zeros(r)).toEqual(['腹筋'])
    expect(r.projected['ふくらはぎ'] ?? 0).toBeGreaterThan(0)
  })
  it('pinned に存在しない id を渡しても壊れない。pinned の種目は枠から外れても1日1回だけ入る', () => {
    const { data } = withCalf()
    const r = buildSplitPlan(data, CATALOG, TODAY, { type: 'full', kinds: kinds3, pinned: ['ghost', 'calf'] })
    for (const d of r.plan.days) expect(d.items.filter(i => i.exerciseId === 'calf')).toHaveLength(1)
  })
  it('時間を延ばす案内：不足の筋肉が減る最初の時間を返し、減らなければ undefined', () => {
    const data = defaultData()
    const base = { type: 'full' as const, kinds: kinds3, minutes: 45 }
    const hint = suggestLongerMinutes(data, CATALOG, TODAY, base)
    const now = buildSplitPlan(data, CATALOG, TODAY, base).shortfalls.length
    if (hint) {
      expect(hint.minutes).toBeGreaterThan(45)
      expect(hint.fixed.length).toBeGreaterThan(0)
      expect(buildSplitPlan(data, CATALOG, TODAY, { ...base, minutes: hint.minutes }).shortfalls.length).toBeLessThan(now)
    }
    // 最長（90分）からはもう延ばせない
    expect(suggestLongerMinutes(data, CATALOG, TODAY, { ...base, minutes: 90 })).toBeUndefined()
  })
  it('不足がなければ案内なし', () => {
    const data: AppData = { ...defaultData(), exercises: rich() }
    const r = buildSplitPlan(data, CATALOG, TODAY, { type: 'upper_lower', kinds: splitOptions(4)[0].kinds, minutes: 90 })
    if (r.shortfalls.length === 0) expect(suggestLongerMinutes(data, CATALOG, TODAY, { type: 'upper_lower', kinds: splitOptions(4)[0].kinds, minutes: 90 })).toBeUndefined()
  })
})

describe('週の上限（WEEKLY_MAX）を超えない', () => {
  const sets: Array<{ name: string; exercises: () => Exercise[] }> = [
    { name: '登録がカタログ全部', exercises: rich },
    { name: '既定の種目', exercises: defaults },
  ]
  for (const { name, exercises } of sets) {
    it(`${name}：すべての分け方 × 重点（なし・1つずつ）× 45/60/75/90分で over が空`, () => {
      const data = { ...defaultData(), exercises: exercises() }
      for (const o of ALL_OPTIONS) {
        for (const minutes of [45, 60, 75, 90]) {
          for (const focus of [undefined, ...MUSCLES.map(m => [m])]) {
            const r = buildSplitPlan(data, CATALOG, TODAY, { type: o.type, kinds: o.kinds, minutes, focus })
            expect(r.over, `${o.n}回 ${o.type} ${minutes}分 重点${focus?.[0] ?? 'なし'}`).toEqual([])
            for (const m of MUSCLES) expect(r.projected[m] ?? 0).toBeLessThanOrEqual(WEEKLY_MAX + 1e-9)
          }
        }
      }
    })
  }
  it('週5回・全身・重点 背中：背中は上限20以下（以前は25になった）', () => {
    const data = { ...defaultData(), exercises: rich() }
    const r = buildSplitPlan(data, CATALOG, TODAY, { type: 'full', kinds: ['full', 'full', 'full', 'full', 'full'], focus: ['背中'], minutes: 90 })
    expect(r.projected['背中'] ?? 0).toBeLessThanOrEqual(WEEKLY_MAX)
    expect(r.over).toEqual([])
  })
  it('allocateSets：最初の2セットを置く時点で上限を超える種目は置かない', () => {
    const ex = (id: string): Exercise => ({ id, name: id, primary: ['胸'], secondary: [], equipment: 'barbell', tool: 'barbell' } as unknown as Exercise)
    const list = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k'].map(ex) // 11種目 × 2セット = 22 > 20
    const a = allocateSets([{ kind: 'push', exerciseIds: list.map(e => e.id) }], list, {}, { restSeconds: 120 })
    expect(a.over).toEqual([])
    expect(a.items[0].length).toBe(10)
    expect(a.projected['胸']).toBe(20)
  })
})

describe('手で変えたセット数（manual）は組み直しで保つ', () => {
  const data0 = () => ({ ...defaultData(), exercises: rich() })
  const build = () => {
    const data = data0()
    const plan = buildSplitPlan(data, CATALOG, '2026-11-23', { type: 'full', kinds: ['full', 'full', 'full'] }).plan
    return { data: { ...data, splitPlan: plan }, plan }
  }
  it('manual の項目は値を保ち、ほかの項目だけが組み直される', () => {
    const { data, plan } = build()
    const target = plan.days[0].items[0]
    const forced = { ...plan, days: plan.days.map((d, i) => (i === 0 ? { ...d, items: d.items.map((it, j) => (j === 0 ? { ...it, sets: 1, manual: true } : it)) } : d)) }
    const next = reallocate(forced, { ...data, weeklyTargets: Object.fromEntries(MUSCLES.map(m => [m, 14])) }, TODAY)
    const got = next.days[0].items.find(i => i.exerciseId === target.exerciseId)
    expect(got).toEqual({ exerciseId: target.exerciseId, sets: 1, manual: true })
    // manual でない項目に manual は付かない
    expect(next.days.flatMap(d => d.items).filter(i => i.manual)).toHaveLength(1)
  })
  it('manual でも週の上限を超えるときだけ減らす', () => {
    const ex = (id: string): Exercise => ({ id, name: id, primary: ['胸'], secondary: [], equipment: 'barbell', tool: 'barbell' } as unknown as Exercise)
    const list = ['a', 'b', 'c', 'd'].map(ex)
    const plan: SplitPlan = {
      type: 'full', allocatedWeek: '2026-11-23',
      days: [{ id: 'd1', kind: 'push', items: list.map(e => ({ exerciseId: e.id, sets: 5, manual: true })) }],
    }
    const next = reallocate(plan, { ...defaultData(), exercises: list }, TODAY)
    const total = next.days[0].items.reduce((a, i) => a + i.sets, 0)
    expect(total).toBeLessThanOrEqual(WEEKLY_MAX)
    // 5+5+5+5=20 は上限ちょうどなので、減らさない
    expect(next.days[0].items.map(i => i.sets)).toEqual([5, 5, 5, 5])
    // 上限に収まらない手の値（5×5=25）は、収まるまで1セットずつ減らす
    const five: SplitPlan = { ...plan, days: [{ ...plan.days[0], items: [...plan.days[0].items, { exerciseId: 'e', sets: 5, manual: true }] }] }
    const next5 = reallocate(five, { ...defaultData(), exercises: [...list, ex('e')] }, TODAY)
    expect(next5.days[0].items.reduce((a, i) => a + i.sets, 0)).toBeLessThanOrEqual(WEEKLY_MAX)
    expect(next5.days[0].items.every(i => i.manual && i.sets >= 1)).toBe(true)
  })
  it('手で外した種目は組み直しで戻らない（種目は変えない）', () => {
    const { data, plan } = build()
    const dropped = plan.days[0].items[0].exerciseId
    const without = { ...plan, days: plan.days.map((d, i) => (i === 0 ? { ...d, items: d.items.slice(1) } : d)) }
    const next = reallocate(without, data, TODAY)
    expect(next.days[0].items.some(i => i.exerciseId === dropped)).toBe(false)
  })
})

describe('時間の上限', () => {
  it('短い時間でも、見込みの時間が上限を大きく超えない（種目数の下限を下げる）', () => {
    const data = { ...defaultData(), restSeconds: 180, exercises: rich() }
    const r = buildSplitPlan(data, CATALOG, TODAY, { type: 'full', kinds: ['full', 'full'], minutes: 30 })
    for (const m of r.dayMinutes) expect(m).toBeLessThanOrEqual(30)
  })
})

import { describe, expect, it } from 'vitest'
import {
  addMonths, daysInMonth, diffText, earliestRecordMonth, initialMonth, monthOf, monthReport, monthStartOffset, signed, weightComment,
} from './monthly'
import type { AppData, Exercise, Session, SetLog, Target } from './types'

const bench: Exercise = {
  id: 'bench', name: 'ベンチプレス', part: '胸', repMin: 6, repMax: 10, increment: 2.5, sets: 3, targetRir: 2,
  primary: ['胸'], secondary: ['上腕三頭筋'],
}
const squat: Exercise = {
  id: 'squat', name: 'スクワット', part: '脚', repMin: 5, repMax: 8, increment: 2.5, sets: 3, targetRir: 2,
  primary: ['大腿四頭筋'], secondary: [],
}

const set = (weight: number, reps: number, done = true): SetLog => ({ weight, reps, done, rir: 0 })
const tgt = (weight: number, reps: number, sets = 1): Target => ({ kind: 'reps', weight, reps, sets, rir: 2, reason: '' })
const ses = (date: string, id: string, sets: SetLog[], extra: Partial<Session> = {}, t?: Target): Session => ({
  id: `${date}-${id}`, date, entries: [{ exerciseId: id, sets, target: t }], ...extra,
})
const data = (sessions: Session[], extra: Partial<AppData> = {}): AppData => ({
  version: 1, exercises: [bench, squat], sessions, restSeconds: 120, weeklyTargets: {}, ...extra,
})

describe('月の日付', () => {
  it('月の加減算と日数', () => {
    expect(addMonths('2026-01', -1)).toBe('2025-12')
    expect(addMonths('2026-12', 1)).toBe('2027-01')
    expect(daysInMonth('2026-02')).toBe(28)
    expect(daysInMonth('2028-02')).toBe(29)
    expect(monthOf('2026-11-30')).toBe('2026-11')
  })
  it('月曜始まりの列（2026-11-01 は日曜 = 6）', () => {
    expect(monthStartOffset('2026-11')).toBe(6)
    expect(monthStartOffset('2026-06')).toBe(0) // 2026-06-01 は月曜
  })
})

describe('前月比の文言', () => {
  it('記号・差・前月の値', () => {
    expect(diffText(12, 9, '回', '前月')).toBe('▲3回（前月 9回）')
    expect(diffText(77, 82, '%', '前月')).toBe('▼5%（前月 82%）')
    expect(diffText(9, 9, '回', '前月')).toBe('変わらず（前月 9回）')
    expect(diffText(5, 7, '回', '前月の同じ時期')).toBe('▼2回（前月の同じ時期 7回）')
  })
  it('符号つきの数', () => {
    expect(signed(-0.7)).toBe('−0.7')
    expect(signed(2)).toBe('+2')
    expect(signed(0.04)).toBe('±0')
  })
})

describe('月の境界と空の状態', () => {
  it('月初・月末の記録をその月に数え、前後の月に混ぜない', () => {
    const d = data([
      ses('2026-10-31', 'bench', [set(60, 10)]),
      ses('2026-11-01', 'bench', [set(60, 10)]),
      ses('2026-11-30', 'bench', [set(60, 10)]),
      ses('2026-12-01', 'bench', [set(60, 10)]),
    ])
    expect(monthReport(d, '2026-11', '2026-12-15').stats.sessions).toBe(2)
    expect(monthReport(d, '2026-10', '2026-12-15').stats.sessions).toBe(1)
  })
  it('未完了のセットだけの記録は数えない', () => {
    const d = data([ses('2026-11-05', 'bench', [set(60, 10, false)])])
    expect(earliestRecordMonth(d)).toBeUndefined()
    expect(monthReport(d, '2026-11', '2026-11-20').state).toBe('noRecords')
  })
  it('記録がまったくない → noRecords、‹ › とも不可', () => {
    const r = monthReport(data([]), '2026-11', '2026-11-20')
    expect(r.state).toBe('noRecords')
    expect(r.canGoPrev).toBe(false)
    expect(r.canGoNext).toBe(false)
  })
  it('その月の記録0回 → emptyMonth。前の月に記録があるかを返す', () => {
    const d = data([ses('2026-10-05', 'bench', [set(60, 10)]), ses('2026-10-12', 'bench', [set(60, 10)])])
    const r = monthReport(d, '2026-11', '2026-11-20')
    expect(r.state).toBe('emptyMonth')
    expect(r.prevHasRecords).toBe(true)
    expect(r.canGoPrev).toBe(true)
  })
  it('記録1回、または今月で経過1週未満 → sparse（筋肉・伸びは出さない）', () => {
    const one = data([ses('2026-11-05', 'bench', [set(60, 10)])])
    expect(monthReport(one, '2026-11', '2026-11-20').state).toBe('sparse')
    const two = data([ses('2026-11-02', 'bench', [set(60, 10)]), ses('2026-11-04', 'bench', [set(60, 10)])])
    const r = monthReport(two, '2026-11', '2026-11-06')
    expect(r.state).toBe('sparse')
    expect(r.muscles).toEqual([])
    expect(r.gainers).toEqual([])
    expect(monthReport(two, '2026-11', '2026-11-20').state).toBe('full')
  })
  it('最も古い月では ‹ 不可、今月では › 不可', () => {
    const d = data([ses('2026-10-05', 'bench', [set(60, 10)])])
    expect(monthReport(d, '2026-10', '2026-11-20').canGoPrev).toBe(false)
    expect(monthReport(d, '2026-11', '2026-11-20').canGoNext).toBe(false)
    expect(monthReport(d, '2026-10', '2026-11-20').canGoNext).toBe(true)
  })
})

describe('initialMonth', () => {
  const two = (m: string) => [ses(`${m}-02`, 'bench', [set(60, 10)]), ses(`${m}-09`, 'bench', [set(60, 10)])]
  it('1〜7日は前の月', () => {
    const d = data([...two('2026-10'), ...two('2026-11')])
    expect(initialMonth(d, '2026-11-07')).toBe('2026-10')
    expect(initialMonth(d, '2026-11-10')).toBe('2026-11')
  })
  it('今月の記録が2回未満なら前の月', () => {
    const d = data([...two('2026-10'), ses('2026-11-10', 'bench', [set(60, 10)])])
    expect(initialMonth(d, '2026-11-20')).toBe('2026-10')
  })
  it('前の月が記録より前なら今月のまま。記録がなければ今月', () => {
    expect(initialMonth(data(two('2026-11')), '2026-11-03')).toBe('2026-11')
    expect(initialMonth(data([]), '2026-11-03')).toBe('2026-11')
  })
})

describe('集計と前月比', () => {
  const base = [
    ses('2026-10-05', 'bench', [set(60, 10), set(60, 10)], {}, tgt(60, 10, 2)),
    ses('2026-10-12', 'bench', [set(60, 10)], {}, tgt(70, 10, 1)),
    ses('2026-10-20', 'bench', [set(60, 10)]),
  ]
  it('回数・総セット・達成率', () => {
    const d = data([
      ...base,
      ses('2026-11-02', 'bench', [set(60, 10), set(60, 10)], {}, tgt(60, 10, 2)),
      ses('2026-11-09', 'squat', [set(100, 5)]),
    ])
    const r = monthReport(d, '2026-11', '2026-11-30')
    expect(r.stats.sessions).toBe(2)
    expect(r.stats.totalSets).toBe(3)
    expect(r.stats.rate).toBe(1)
    expect(r.prev?.sessions).toBe(3)
    expect(r.prev?.totalSets).toBe(4)
    expect(r.prev?.rate).toBe(0.5)
  })
  it('今月の途中は、前月の同じ日数までと比べる', () => {
    const d = data([
      ...base,
      ses('2026-11-02', 'bench', [set(60, 10)]),
      ses('2026-11-04', 'bench', [set(60, 10)]),
    ])
    // 11/12 時点 → 前月は 10/1〜10/12 の2回（10/20 は含めない）
    const r = monthReport(d, '2026-11', '2026-11-12')
    expect(r.prevSameDays).toBe(true)
    expect(r.prev?.sessions).toBe(2)
    expect(r.elapsedDays).toBe(12)
    // 終わった月は前月まるごと
    expect(monthReport(d, '2026-10', '2026-11-12').prevSameDays).toBe(false)
  })
  it('前月に記録がなければ比べる月なし（prev undefined）', () => {
    const d = data([ses('2026-11-02', 'bench', [set(60, 10)]), ses('2026-11-09', 'bench', [set(60, 10)])])
    expect(monthReport(d, '2026-11', '2026-11-20').prev).toBeUndefined()
  })
  it('自己ベストの数：前月までの最高を上回った種目だけ。初記録は数えない', () => {
    const d = data([
      ses('2026-10-05', 'bench', [set(60, 10)]),
      ses('2026-11-05', 'bench', [set(70, 10)]),
      ses('2026-11-12', 'squat', [set(100, 5)]),
    ])
    const r = monthReport(d, '2026-11', '2026-11-30')
    expect(r.stats.prCount).toBe(1)
    expect(r.prs.map(p => p.name)).toEqual(['ベンチプレス'])
  })
})

describe('筋肉の週あたり平均', () => {
  it('月の合計 ÷（日数÷7）。終わった月は日数全体、今月は今日まで', () => {
    // 4週ちょうどの2月：胸の主働 14セット + 補助... bench は胸1・上腕三頭筋0.5
    const sessions = [
      ses('2026-02-03', 'bench', [set(60, 10), set(60, 10), set(60, 10), set(60, 10), set(60, 10), set(60, 10), set(60, 10)]),
      ses('2026-02-10', 'bench', [set(60, 10), set(60, 10), set(60, 10), set(60, 10), set(60, 10), set(60, 10), set(60, 10)]),
    ]
    const r = monthReport(data(sessions), '2026-02', '2026-03-05')
    expect(r.weeks).toBe(4)
    const chest = r.muscles.find(m => m.muscle === '胸')
    expect(chest?.volume).toBe(3.5) // 14 ÷ 4
    expect(chest?.target).toBe(10)
    expect(chest?.level).toBe('short')
    expect(r.muscles.find(m => m.muscle === '上腕三頭筋')?.volume).toBe(1.8) // 7 ÷ 4 = 1.75
    // 今月の途中（14日まで = 2週）
    const cur = monthReport(data(sessions), '2026-02', '2026-02-14')
    expect(cur.weeks).toBe(2)
    expect(cur.muscles.find(m => m.muscle === '胸')?.volume).toBe(7)
  })
  it('週の目標（weeklyTargets）と同じ物差しで段階を出す', () => {
    const many = Array.from({ length: 12 }, () => set(60, 10))
    const sessions = [ses('2026-02-03', 'bench', many), ses('2026-02-10', 'bench', many), ses('2026-02-17', 'bench', many)]
    const r = monthReport(data(sessions, { weeklyTargets: { 胸: 5 } }), '2026-02', '2026-03-05')
    const chest = r.muscles.find(m => m.muscle === '胸')
    expect(chest?.volume).toBe(9) // 36 ÷ 4
    expect(chest?.level).toBe('achieved')
  })
})

describe('伸びた種目・止まった種目', () => {
  const series = (date: string, id: string, w: number) => ses(date, id, [set(w, 5)])
  it('前月の最高と今月の最高を比べる。今月の記録が2回未満の種目は判定しない', () => {
    const d = data([
      series('2026-10-05', 'bench', 60),
      series('2026-10-12', 'squat', 100),
      series('2026-11-03', 'bench', 60),
      series('2026-11-10', 'bench', 65),
      series('2026-11-17', 'squat', 120), // 今月1回だけ → 除外
      series('2026-11-20', 'bench', 62),
    ])
    const r = monthReport(d, '2026-11', '2026-11-30')
    expect(r.gainers.map(g => g.name)).toEqual(['ベンチプレス'])
    expect(r.gainers[0].basis).toBe('prevMonth')
    expect(r.gainers[0].pct).toBeGreaterThan(0)
    expect(r.stalled).toEqual([])
  })
  it('前月に記録がなければ、月の最初の記録と比べる', () => {
    const d = data([
      series('2026-11-03', 'bench', 60),
      series('2026-11-10', 'bench', 70),
      series('2026-11-17', 'squat', 100),
      series('2026-11-24', 'squat', 100),
    ])
    const r = monthReport(d, '2026-11', '2026-11-30')
    expect(r.gainers.map(g => g.name)).toEqual(['ベンチプレス'])
    expect(r.gainers[0].basis).toBe('monthStart')
    expect(r.stalled.map(g => g.name)).toEqual(['スクワット'])
    expect(r.stalled[0].pct).toBe(0)
  })
  it('伸びが0以下（下がった）は止まっている側に入り、下がった順', () => {
    const d = data([
      series('2026-10-05', 'bench', 80),
      series('2026-10-06', 'squat', 100),
      series('2026-11-03', 'bench', 60),
      series('2026-11-10', 'bench', 60),
      series('2026-11-03', 'squat', 90),
      series('2026-11-10', 'squat', 100),
    ])
    const r = monthReport(d, '2026-11', '2026-11-30')
    expect(r.gainers).toEqual([])
    expect(r.stalled.map(g => g.name)).toEqual(['ベンチプレス', 'スクワット'])
    expect(r.stalled[0].pct).toBeLessThan(0)
    expect(r.stalled[1].pct).toBe(0)
  })
  it('伸びの大きい順に並ぶ', () => {
    const d = data([
      series('2026-10-05', 'bench', 60),
      series('2026-10-06', 'squat', 100),
      series('2026-11-03', 'bench', 60),
      series('2026-11-10', 'bench', 63),
      series('2026-11-03', 'squat', 100),
      series('2026-11-10', 'squat', 110),
    ])
    expect(monthReport(d, '2026-11', '2026-11-30').gainers.map(g => g.name)).toEqual(['スクワット', 'ベンチプレス'])
  })
})

describe('体重', () => {
  it('その月に記録がなければ undefined', () => {
    const d = data([ses('2026-11-02', 'bench', [set(60, 10)]), ses('2026-11-09', 'bench', [set(60, 10)])])
    expect(monthReport(d, '2026-11', '2026-11-30').weight).toBeUndefined()
  })
  it('月初・月末・差を出す', () => {
    const d = data([
      ses('2026-11-02', 'bench', [set(60, 10)], { bodyWeight: 68.9 }),
      ses('2026-11-16', 'bench', [set(60, 10)], { bodyWeight: 68.5 }),
      ses('2026-11-27', 'bench', [set(60, 10)], { bodyWeight: 68.2 }),
    ])
    const w = monthReport(d, '2026-11', '2026-11-30').weight
    expect(w?.first).toBe(68.9)
    expect(w?.last).toBe(68.2)
    expect(w?.diff).toBe(-0.7)
    expect(w?.points).toHaveLength(3)
  })
  it('1回だけならコメントなし', () => {
    const d = data([ses('2026-11-02', 'bench', [set(60, 10)], { bodyWeight: 68.9 })])
    expect(monthReport(d, '2026-11', '2026-11-30').weight?.comment).toBeUndefined()
  })
  it('目的に合わせた文言', () => {
    // 4週で 70 → 69（約 -0.36%/週）：減りすぎの目安（0.5%）未満
    expect(weightComment('gain', 70, 69, '2026-11-01', '2026-11-29')).toBeUndefined()
    // 4週で 70 → 68（約 -0.71%/週）
    expect(weightComment('gain', 70, 68, '2026-11-01', '2026-11-29')).toBe('体重が減っています')
    expect(weightComment(undefined, 70, 68, '2026-11-01', '2026-11-29')).toBe('体重が減っています')
    expect(weightComment('maintain', 70, 68, '2026-11-01', '2026-11-29')).toBe('体重が減っています')
    expect(weightComment('cut', 70, 68, '2026-11-01', '2026-11-29')).toBe('減量のペースどおりです')
    // 2週で 70 → 68（週 1.4%）：速すぎ
    expect(weightComment('cut', 70, 68, '2026-11-01', '2026-11-15')).toBe('減るペースがやや速めです')
    expect(weightComment('cut', 70, 71, '2026-11-01', '2026-11-29')).toBe('体重が増えています')
    expect(weightComment('off', 70, 60, '2026-11-01', '2026-11-29')).toBeUndefined()
  })
})

describe('カレンダー', () => {
  it('トレーニングした日（重複なし・昇順）と今日', () => {
    const d = data([
      ses('2026-11-09', 'bench', [set(60, 10)]),
      ses('2026-11-02', 'bench', [set(60, 10)]),
      ses('2026-11-02', 'squat', [set(60, 10)]),
      ses('2026-11-20', 'bench', [set(60, 10, false)]),
    ])
    const r = monthReport(d, '2026-11', '2026-11-12')
    expect(r.trainedDays).toEqual([2, 9])
    expect(r.todayDay).toBe(12)
    expect(monthReport(d, '2026-11', '2026-12-12').todayDay).toBeUndefined()
  })
})

/**
 * 分割法のメニュー作り（純粋関数）。
 *
 * 週の回数・分け方から各日の種目とセット数を組み、筋肉ごとの週の部分セット数の見込みと不足を返す。
 * 数値の区別：
 * - 論文の値：WEEKLY_MIN / WEEKLY_MAX / SESSION_CAP（logic.ts のコメントを参照）。
 * - 「設計値・暫定」：このファイルの他の数値・表はすべてアプリの設計値で、論文の値ではない。
 *   分割の優劣は研究では決まっていない（量をそろえれば頻度の差は筋肥大でほぼ見えない：
 *   Schoenfeld 2019 PMID 30558493 抄録、Pelland 2025 PMID 41343037 抄録）。
 *   「各筋肉が週2回以上」は頻度の効果ではなく、1回の量の上限（SESSION_CAP）と週目標からの算数で決めた設計値。
 */
import type { CatalogItem, MovementPattern } from './catalog'
import { addVolume, SESSION_CAP, weekStart, WEEKLY_MAX, weeklyTarget } from './logic'
import type { Volume } from './logic'
import type {
  AppData, Exercise, Muscle, SplitDay, SplitDayKind, SplitItem, SplitPlan, SplitType,
} from './types'
import { MUSCLES } from './types'

// ---------- 設計値・暫定（根拠となる論文はない） ----------

/** 1種目のセット数の下限・上限（設計値・暫定） */
export const MIN_SETS_PER_EX = 2
export const MAX_SETS_PER_EX = 5
/** 1回の時間の上限の既定（分）（設計値・暫定） */
export const SESSION_MINUTES_DEFAULT = 60
/** 1セットの動作時間（秒）。休憩は data.restSeconds を使う（設計値・暫定） */
export const SET_SECONDS = 40
/** ウォームアップの時間（分）（設計値・暫定） */
export const WARMUP_MINUTES = 10
/** 1日の種目数の下限・上限（設計値・暫定） */
export const MIN_ITEMS_PER_DAY = 4
export const MAX_ITEMS_PER_DAY = 8
/** 時間が短くて合計セット数が足りないときの種目数の下限（設計値・暫定） */
export const ABSOLUTE_MIN_ITEMS_PER_DAY = 2
/** 1回の時間の既定（分）：週2〜3回は長めの75分、週4回以上は60分（設計値・暫定。論文の値ではない） */
export const MINUTES_DEFAULT_FEW_DAYS = 75
export const MINUTES_DEFAULT_MANY_DAYS = 60
export function defaultMinutesFor(daysPerWeek: number): number {
  return daysPerWeek <= 3 ? MINUTES_DEFAULT_FEW_DAYS : MINUTES_DEFAULT_MANY_DAYS
}
/** 種目数を決めるときに確保したい 1種目あたりの平均セット数（設計値・暫定。重点の筋肉に回す余裕を残す） */
export const TARGET_SETS_PER_ITEM = 3

const EPS = 1e-9

export const SPLIT_DAY_LABELS: Record<SplitDayKind, string> = {
  full: '全身', upper: '上半身', lower: '下半身', push: '押す日', pull: '引く日', legs: '脚の日',
}

// ---------- 分割の案 ----------

export interface SplitOption {
  type: SplitType
  kinds: SplitDayKind[]
  recommended: boolean
}

const rep = (kind: SplitDayKind, n: number): SplitDayKind[] => Array.from({ length: n }, () => kind)

/** おすすめ（初期選択）は設計値。1回の量が無理なく収まり、各筋肉が週2〜3回になる並び */
const OPTIONS: Record<number, SplitOption[]> = {
  2: [{ type: 'full', kinds: rep('full', 2), recommended: true }],
  3: [
    { type: 'full', kinds: rep('full', 3), recommended: true },
    { type: 'full_upper_lower', kinds: ['upper', 'lower', 'full'], recommended: false },
  ],
  4: [
    { type: 'upper_lower', kinds: ['upper', 'lower', 'upper', 'lower'], recommended: true },
    { type: 'full', kinds: rep('full', 4), recommended: false },
  ],
  5: [
    { type: 'upper_lower_ppl', kinds: ['upper', 'lower', 'push', 'pull', 'legs'], recommended: true },
    { type: 'full', kinds: rep('full', 5), recommended: false },
  ],
  6: [
    { type: 'ppl', kinds: ['push', 'pull', 'legs', 'push', 'pull', 'legs'], recommended: true },
    { type: 'upper_lower', kinds: ['upper', 'lower', 'upper', 'lower', 'upper', 'lower'], recommended: false },
  ],
}

/** 週の回数に合う分割の案（おすすめを先頭に）。2〜6 の整数以外は空配列。週1回の部位分割は出さない */
export function splitOptions(daysPerWeek: number): SplitOption[] {
  if (!Number.isInteger(daysPerWeek)) return []
  return (OPTIONS[daysPerWeek] ?? []).map(o => ({ ...o, kinds: [...o.kinds] }))
}

/** 日の種類ごとに配る筋肉（設計値。腹筋を下半身・脚の日に置くのは上半身の日が長くなりやすいため） */
const DAY_MUSCLES: Record<SplitDayKind, Muscle[]> = {
  full: [...MUSCLES],
  upper: ['胸', '背中', '肩前部', '肩側部', '肩後部', '上腕二頭筋', '上腕三頭筋'],
  lower: ['大腿四頭筋', 'ハムストリング', '臀筋', 'ふくらはぎ', '腹筋'],
  push: ['胸', '肩前部', '肩側部', '上腕三頭筋'],
  pull: ['背中', '肩後部', '上腕二頭筋'],
  legs: ['大腿四頭筋', 'ハムストリング', '臀筋', 'ふくらはぎ', '腹筋'],
}

export function dayMuscles(kind: SplitDayKind): Muscle[] {
  return [...DAY_MUSCLES[kind]]
}

/** 各筋肉の週の回数（主働筋として配る日の数）。0 回の筋肉は含めない */
export function muscleFrequency(kinds: SplitDayKind[]): Partial<Record<Muscle, number>> {
  const out: Partial<Record<Muscle, number>> = {}
  for (const k of kinds) for (const m of DAY_MUSCLES[k]) out[m] = (out[m] ?? 0) + 1
  return out
}

// ---------- 曜日の割り当て ----------

/** 予定がないときの曜日の初期案（0=日〜6=土）（設計値・暫定） */
export const DEFAULT_WEEKDAYS: Record<number, number[]> = {
  2: [1, 4], 3: [1, 3, 5], 4: [1, 2, 4, 5], 5: [1, 2, 3, 5, 6], 6: [1, 2, 3, 4, 5, 6],
}

export interface WeekdayAssignment {
  /** kinds と同じ並びの曜日（0=日〜6=土）。kinds[i] を weekdays[i] の曜日にやる */
  weekdays: number[]
  /** 同じ筋肉の日が連日になる並びしか作れなかったとき true（注意を出すだけで、禁止はしない） */
  backToBack: boolean
}

/** 並べ方の点数：同じ筋肉を配った日どうしの間隔（週をまたぐ間隔も含む）が連日（1日）なら 1 点減点（設計値） */
function backToBackPenalty(seq: { weekday: number; kind: SplitDayKind }[]): number {
  let pen = 0
  for (const m of MUSCLES) {
    const ws = seq.filter(s => DAY_MUSCLES[s.kind].includes(m)).map(s => s.weekday)
    if (ws.length < 2) continue
    for (let i = 0; i < ws.length; i++) {
      const next = i + 1 < ws.length ? ws[i + 1] : ws[0] + 7
      if (next - ws[i] === 1) pen++
    }
  }
  return pen
}

/**
 * 分割の日を曜日に割り当てる。days は 0〜6 の整数に絞り、重複を除いて昇順にしてから使う。
 * 日の数と曜日の数が違えば undefined。全ての並べ方（最大 7! 通り）を試して減点の最も小さいものを選び、
 * 同点なら元の並び順を優先する。48時間の間隔は目安（設計値）なので、連日しか作れなくても割り当ては返す。
 */
export function assignWeekdays(kinds: SplitDayKind[], days: number[]): WeekdayAssignment | undefined {
  const ws = [...new Set(days.filter(d => Number.isInteger(d) && d >= 0 && d <= 6))].sort((a, b) => a - b)
  if (ws.length !== kinds.length || ws.length === 0 || ws.length > 7) return undefined
  const n = ws.length
  let best: { perm: number[]; pen: number } | undefined
  // 順列を辞書順に列挙（最初が元の並び）
  const perm: number[] = []
  const used = new Array<boolean>(n).fill(false)
  const rec = () => {
    if (perm.length === n) {
      const pen = backToBackPenalty(perm.map((di, j) => ({ weekday: ws[j], kind: kinds[di] })))
      if (!best || pen < best.pen) best = { perm: [...perm], pen }
      return
    }
    for (let i = 0; i < n; i++) {
      if (used[i]) continue
      used[i] = true
      perm.push(i)
      rec()
      perm.pop()
      used[i] = false
    }
  }
  rec()
  const b = best as { perm: number[]; pen: number } | undefined
  if (!b) return undefined
  const weekdays = new Array<number>(n).fill(0)
  b.perm.forEach((di, j) => { weekdays[di] = ws[j] })
  return { weekdays, backToBack: b.pen > 0 }
}

// ---------- 種目選び ----------

/** 日の枠：筋肉＋動きの型（patterns は優先順）。focusOnly は重点にその筋肉があるときだけ使う枠（設計値） */
interface Slot { muscle: Muscle; patterns: MovementPattern[]; also?: Muscle; focusOnly?: boolean }

const LOWER_SLOTS: Slot[] = [
  { muscle: '大腿四頭筋', patterns: ['squat'], also: '臀筋' },
  { muscle: 'ハムストリング', patterns: ['hinge'], also: '臀筋' },
  { muscle: 'ハムストリング', patterns: ['knee_flexion'] },
  { muscle: '大腿四頭筋', patterns: ['knee_extension', 'lunge'] },
  { muscle: 'ふくらはぎ', patterns: ['calf'] },
  { muscle: '腹筋', patterns: ['trunk'] },
  { muscle: '臀筋', patterns: ['hip_extension'], focusOnly: true },
]

/** 日の種類ごとの枠（優先順。後ろの枠ほど、時間が足りないときに先に外れる）。設計値・暫定 */
const SLOTS: Record<SplitDayKind, Slot[]> = {
  upper: [
    { muscle: '胸', patterns: ['horizontal_push'] },
    { muscle: '背中', patterns: ['vertical_pull', 'horizontal_pull'] },
    { muscle: '肩前部', patterns: ['vertical_push'] },
    { muscle: '肩側部', patterns: ['shoulder_abduction'] },
    { muscle: '肩後部', patterns: ['rear_delt'] },
    { muscle: '上腕二頭筋', patterns: ['elbow_flexion'] },
    { muscle: '上腕三頭筋', patterns: ['elbow_extension'] },
    { muscle: '背中', patterns: ['horizontal_pull', 'vertical_pull'] },
    { muscle: '胸', patterns: ['chest_fly'] },
  ],
  lower: LOWER_SLOTS,
  legs: LOWER_SLOTS,
  push: [
    { muscle: '胸', patterns: ['horizontal_push'] },
    { muscle: '肩前部', patterns: ['vertical_push'] },
    { muscle: '肩側部', patterns: ['shoulder_abduction'] },
    { muscle: '上腕三頭筋', patterns: ['elbow_extension'] },
    { muscle: '胸', patterns: ['chest_fly'] },
  ],
  pull: [
    { muscle: '背中', patterns: ['vertical_pull', 'horizontal_pull'] },
    { muscle: '背中', patterns: ['horizontal_pull', 'vertical_pull'] },
    { muscle: '肩後部', patterns: ['rear_delt'] },
    { muscle: '上腕二頭筋', patterns: ['elbow_flexion'] },
  ],
  full: [
    { muscle: '胸', patterns: ['horizontal_push'] },
    { muscle: '背中', patterns: ['vertical_pull', 'horizontal_pull'] },
    { muscle: '大腿四頭筋', patterns: ['squat'], also: '臀筋' },
    { muscle: 'ハムストリング', patterns: ['hinge'], also: '臀筋' },
    { muscle: '肩側部', patterns: ['shoulder_abduction'] },
    { muscle: '上腕二頭筋', patterns: ['elbow_flexion'] },
    { muscle: '上腕三頭筋', patterns: ['elbow_extension'] },
    { muscle: 'ふくらはぎ', patterns: ['calf'] },
    { muscle: 'ハムストリング', patterns: ['knee_flexion'] },
    { muscle: '腹筋', patterns: ['trunk'] },
    { muscle: '肩前部', patterns: ['vertical_push'] },
    { muscle: '背中', patterns: ['horizontal_pull', 'vertical_pull'] },
    { muscle: '肩後部', patterns: ['rear_delt'] },
    { muscle: '臀筋', patterns: ['hip_extension'], focusOnly: true },
  ],
}

/** 候補の点数の重み（すべて設計値・暫定。根拠のある数値ではない。substitute.ts と同じ考え方） */
const SCORE = { pattern: 100, patternStep: 10, unknownPattern: 50, compound: 30, loadability: 5, lengthened: 5, equipmentRepeat: -8, pinned: 1000 }

/** 1日の種目数の上限。時間の上限から決める（TARGET_SETS_PER_ITEM セット前後を確保。設計値・暫定） */
export function maxItemsForMinutes(minutes: number | undefined, restSeconds: number): number {
  if (minutes === undefined) return MAX_ITEMS_PER_DAY
  const cap = setsCapForMinutes(minutes, restSeconds)
  // 下限は 4 種目。ただし各種目の最小セット数（2）でも収まらない短い時間では、収まる数まで下げる（最低 2 種目）
  const floorItems = cap >= MIN_ITEMS_PER_DAY * MIN_SETS_PER_EX
    ? MIN_ITEMS_PER_DAY
    : Math.min(MIN_ITEMS_PER_DAY, Math.max(ABSOLUTE_MIN_ITEMS_PER_DAY, Math.floor(cap / MIN_SETS_PER_EX)))
  return Math.max(floorItems, Math.min(MAX_ITEMS_PER_DAY, Math.floor(cap / TARGET_SETS_PER_ITEM)))
}

/** 時間の上限に収まる 1日の合計セット数 */
function setsCapForMinutes(minutes: number, restSeconds: number): number {
  return Math.max(0, Math.floor(((minutes - WARMUP_MINUTES) * 60) / (SET_SECONDS + Math.max(0, restSeconds))))
}

/** 種目の属性。カタログの種目はそのまま、登録済みの種目は同名のカタログから引く（なければ型不明） */
function attrs(ex: Exercise, catalog: CatalogItem[]) {
  const found = catalog.find(c => c.name === ex.name)
  return {
    pattern: found?.pattern,
    compound: found?.compound ?? ex.primary.length + ex.secondary.length >= 2,
    loadability: found?.loadability ?? 1,
    lengthened: found?.lengthened ?? false,
  }
}

const rotate = <T>(xs: T[], k: number): T[] => (xs.length === 0 ? xs : [...xs.slice(k % xs.length), ...xs.slice(0, k % xs.length)])

export interface MissingSlot {
  dayIndex: number
  /** 枠で狙った動きの型 */
  slot: MovementPattern
  /** 枠の筋肉 */
  muscle: Muscle
  /** 登録済みに合う種目がなかったので、カタログから出す提案（自動では登録しない） */
  candidates: CatalogItem[]
}

/**
 * 種目選び。登録済み（exercises）を優先し、合う種目がない枠はカタログの候補を返す。
 * 同じ日に同じ動きの型を重ねない。同じ種類の日が複数あれば、2回目以降は枠の型の優先順を回して違う種目を選ぶ。
 * 各日の並びは多関節 → 単関節（Nunes 2021 PMID 32077380 抄録：筋力は先に行う種目ほど伸びる。筋肥大は順番で差なし）。
 * opts.maxItems で 1日の種目数を絞る（枠の後ろから外す。重点の筋肉の枠は先に残す）。
 */
export function selectExercises(
  kinds: SplitDayKind[], exercises: Exercise[], catalog: CatalogItem[],
  opts: { maxItems?: number; focus?: Muscle[]; pinned?: string[] } = {},
): { days: string[][]; missing: MissingSlot[] } {
  const focus = new Set(opts.focus ?? [])
  const pinned = new Set(opts.pinned ?? [])
  const pinnedExs = exercises.filter(e => pinned.has(e.id))
  const ownedNames = new Set(exercises.map(e => e.name))
  const days: string[][] = []
  const missing: MissingSlot[] = []
  const occurrence = new Map<SplitDayKind, number>()

  kinds.forEach((kind, dayIndex) => {
    const k = occurrence.get(kind) ?? 0
    occurrence.set(kind, k + 1)

    // 枠の優先順：重点の筋肉の枠を先頭へ（それ以外は元の順）。重点でない focusOnly の枠は使わない
    const indexed = SLOTS[kind].map((slot, idx) => ({ slot, idx }))
      .filter(({ slot }) => !slot.focusOnly || focus.has(slot.muscle))
    const isFocus = ({ slot }: { slot: Slot }) => focus.has(slot.muscle) || (slot.also !== undefined && focus.has(slot.also))
    // ユーザーが足した種目（pinned）が入る枠は、いちばん先に残す（枠の型が合うときだけ。設計値・暫定）
    const isPinnedSlot = ({ slot }: { slot: Slot }) => pinnedExs.some(e => {
      const at = attrs(e, catalog)
      return e.primary.includes(slot.muscle) && (at.pattern === undefined || slot.patterns.includes(at.pattern))
    })
    const ordered = [
      ...indexed.filter(isPinnedSlot),
      ...indexed.filter(x => !isPinnedSlot(x) && isFocus(x)),
      ...indexed.filter(x => !isPinnedSlot(x) && !isFocus(x)),
    ]
    const limit = Math.max(1, opts.maxItems ?? MAX_ITEMS_PER_DAY)
    const kept = ordered.slice(0, limit)

    const usedIds = new Set<string>()
    const usedPatterns = new Set<MovementPattern>()
    const usedEquipment = new Set<string>()
    const chosen: { ex: Exercise; order: number }[] = []

    kept.forEach(({ slot }, order) => {
      const pats = rotate(slot.patterns, k)
      const cands = exercises
        .map((ex, exIdx) => ({ ex, exIdx, at: attrs(ex, catalog) }))
        .filter(({ ex, at }) =>
          !usedIds.has(ex.id) && ex.primary.includes(slot.muscle) &&
          (at.pattern === undefined ? true : pats.includes(at.pattern) && !usedPatterns.has(at.pattern)))
      if (cands.length === 0) {
        const list = catalog
          .filter(c => !ownedNames.has(c.name) && c.primary.includes(slot.muscle) && c.pattern !== undefined &&
            pats.includes(c.pattern) && !usedPatterns.has(c.pattern))
          .map(c => ({ c, pi: pats.indexOf(c.pattern!) }))
          .sort((a, b) =>
            a.pi - b.pi || Number(!!b.c.compound) - Number(!!a.c.compound) ||
            (b.c.loadability ?? 0) - (a.c.loadability ?? 0) || Number(b.c.lengthened) - Number(a.c.lengthened) ||
            a.c.name.localeCompare(b.c.name, 'ja'))
          .slice(0, 3)
          .map(x => x.c)
        missing.push({ dayIndex, slot: pats[0], muscle: slot.muscle, candidates: list })
        return
      }
      const scored = cands.map(({ ex, exIdx, at }) => {
        const pi = at.pattern === undefined ? -1 : pats.indexOf(at.pattern)
        const score =
          (pi < 0 ? SCORE.unknownPattern : SCORE.pattern - SCORE.patternStep * pi) +
          (at.compound ? SCORE.compound : 0) + SCORE.loadability * at.loadability +
          (at.lengthened ? SCORE.lengthened : 0) +
          (usedEquipment.has(ex.equipment ?? 'other') ? SCORE.equipmentRepeat : 0) +
          (pinned.has(ex.id) ? SCORE.pinned : 0)
        return { ex, exIdx, at, score }
      })
      scored.sort((a, b) => b.score - a.score || a.exIdx - b.exIdx)
      const top = scored[0]
      usedIds.add(top.ex.id)
      if (top.at.pattern) usedPatterns.add(top.at.pattern)
      usedEquipment.add(top.ex.equipment ?? 'other')
      chosen.push({ ex: top.ex, order })
    })

    // 並び順：多関節 → 単関節、多関節の中では強度の出しやすさ（loadability）の高い順、同じなら枠の順
    chosen.sort((a, b) => {
      const A = attrs(a.ex, catalog), B = attrs(b.ex, catalog)
      return Number(B.compound) - Number(A.compound) || B.loadability - A.loadability || a.order - b.order
    })
    days.push(chosen.map(c => c.ex.id))
  })
  return { days, missing }
}

// ---------- セット数の割り振り ----------

const isMulti = (ex: Exercise) => ex.primary.length + ex.secondary.length >= 2

export interface Shortfall { muscle: Muscle; target: number; projected: number }

export interface Allocation {
  items: SplitItem[][]
  projected: Volume
  /** 週目標に届かない筋肉（差の大きい順）。黙って捨てずに画面に出す */
  shortfalls: Shortfall[]
  /** 週の上限（WEEKLY_MAX）を超えた筋肉 */
  over: Muscle[]
  /** 各日の見込みの時間（分） */
  dayMinutes: number[]
}

/** 1日の見込みの時間（分）= ウォームアップ + 合計セット数 ×（1セットの動作 + 休憩）。種目の入れ替えの時間は含めない（設計値） */
export function estimateMinutes(items: SplitItem[], restSeconds: number): number {
  const sets = items.reduce((a, i) => a + i.sets, 0)
  return Math.round(WARMUP_MINUTES + (sets * (SET_SECONDS + Math.max(0, restSeconds))) / 60)
}

/**
 * セット数の割り振り（貪欲法。同じ入力なら同じ結果）。
 * 各種目を MIN_SETS_PER_EX から始め、主働筋の不足が最も大きい種目に +1 セットずつ足す。
 * 足せる条件：1種目 MAX_SETS_PER_EX 以下／1日1筋肉 SESSION_CAP 以下（補助 0.5 も数える）／週 WEEKLY_MAX 以下／
 * 時間の上限（opts.minutes。未設定なら無制限）。同点は、その日のその筋肉の量が少ない日 → 多関節 → 日の順 → 種目の順。
 * opts.focus の筋肉の不足を先に埋め、そのあと全体を埋める。届かない筋肉は shortfalls に返す。
 */
export function allocateSets(
  days: { kind: SplitDayKind; exerciseIds: string[]; /** 手で決めたセット数（種目の id → セット数）。割り振りで増やさず、週の上限を超えるときだけ減らす */ locked?: Record<string, number> }[],
  exercises: Exercise[],
  targets: AppData['weeklyTargets'],
  opts: { restSeconds: number; minutes?: number; focus?: Muscle[] },
): Allocation {
  const byId = new Map(exercises.map(e => [e.id, e]))
  const exsAll: Exercise[][] = days.map(d => d.exerciseIds.map(id => byId.get(id)).filter((e): e is Exercise => e !== undefined))
  const lockedOf = (d: number, ex: Exercise): number | undefined => {
    const v = days[d].locked?.[ex.id]
    return v === undefined ? undefined : Math.min(MAX_SETS_PER_EX, Math.max(1, Math.round(v)))
  }
  // 最初の置き方：すべての種目を MIN_SETS_PER_EX（手で決めた種目はその値）で置く。
  // 週の上限（WEEKLY_MAX）を超える筋肉があれば、超えなくなるまで 1 つずつ直す（設計値）：
  //   その筋肉が主働筋の種目から、自動の種目を優先して外す（なければ補助筋の種目。手で決めた種目は 1 セットずつ減らし、1 セットなら外す）。
  //   外す種目は、その日のその筋肉の量が多い日 → 後ろの日 → 日の中で後ろの種目の順。置いた時点で上限内にしておくので、あとの +1 も上限内で止まる
  const placed: (number | undefined)[][] = exsAll.map((list, d) => list.map((ex) => lockedOf(d, ex) ?? MIN_SETS_PER_EX))
  const weekOf = (): Volume => {
    let w: Volume = {}
    exsAll.forEach((list, d) => list.forEach((ex, i) => {
      const n = placed[d][i]
      if (n !== undefined) w = addVolume(w, ex, n)
    }))
    return w
  }
  for (;;) {
    const w = weekOf()
    const m = MUSCLES.find(x => (w[x] ?? 0) > WEEKLY_MAX + EPS)
    if (m === undefined) break
    let pick: { d: number; i: number; rank: number[] } | undefined
    for (const role of ['primary', 'secondary'] as const) {
      for (const lockedPass of [false, true]) {
        exsAll.forEach((list, d) => {
          const dayAmount = list.reduce((a, ex, i) => {
            const n = placed[d][i]
            return n === undefined ? a : a + (ex.primary.includes(m) ? n : ex.secondary.includes(m) ? n / 2 : 0)
          }, 0)
          list.forEach((ex, i) => {
            if (placed[d][i] === undefined || !ex[role].includes(m)) return
            if ((lockedOf(d, ex) !== undefined) !== lockedPass) return
            const rank = [dayAmount, d, i]
            if (!pick || rank.some((r, k) => r > pick!.rank[k] && rank.slice(0, k).every((rr, j) => rr === pick!.rank[j]))) pick = { d, i, rank }
          })
        })
        if (pick) break
      }
      if (pick) break
    }
    if (!pick) break
    const cur = placed[pick.d][pick.i] as number
    placed[pick.d][pick.i] = lockedOf(pick.d, exsAll[pick.d][pick.i]) !== undefined && cur > 1 ? cur - 1 : undefined
  }
  let week: Volume = weekOf()
  // 置けた種目だけ残す
  const keep = placed.map(row => row.map(v => v !== undefined))
  const exs: Exercise[][] = exsAll.map((list, d) => list.filter((_, i) => keep[d][i]))
  const sets: number[][] = placed.map(row => row.filter((v): v is number => v !== undefined))
  const isLocked: boolean[][] = exs.map((list, d) => list.map(ex => lockedOf(d, ex) !== undefined))
  const dayVol: Volume[] = exs.map(() => ({}))
  exs.forEach((list, d) => list.forEach((ex, i) => {
    dayVol[d] = addVolume(dayVol[d], ex, sets[d][i])
  }))
  const cap = opts.minutes === undefined ? Infinity : setsCapForMinutes(opts.minutes, opts.restSeconds)
  const dayTotal = sets.map(s => s.reduce((a, b) => a + b, 0))
  const targetOf = (m: Muscle) => weeklyTarget(targets, m)

  const fits = (d: number, ex: Exercise) =>
    ex.primary.every(m => (dayVol[d][m] ?? 0) + 1 <= SESSION_CAP + EPS && (week[m] ?? 0) + 1 <= WEEKLY_MAX + EPS) &&
    ex.secondary.every(m => (dayVol[d][m] ?? 0) + 0.5 <= SESSION_CAP + EPS && (week[m] ?? 0) + 0.5 <= WEEKLY_MAX + EPS)

  const phase = (only: Set<Muscle> | undefined) => {
    for (;;) {
      let best: { d: number; i: number; deficit: number; dayAmount: number; multi: boolean } | undefined
      exs.forEach((list, d) => list.forEach((ex, i) => {
        if (isLocked[d][i] || sets[d][i] >= MAX_SETS_PER_EX || dayTotal[d] >= cap || !fits(d, ex)) return
        // 主働筋のうち、不足が最も大きい筋肉（対象の筋肉に限る）
        let deficit = 0
        let driver: Muscle | undefined
        for (const m of ex.primary) {
          if (only && !only.has(m)) continue
          const df = targetOf(m) - (week[m] ?? 0)
          if (df > deficit + EPS) { deficit = df; driver = m }
        }
        if (driver === undefined) return
        const cand = { d, i, deficit, dayAmount: dayVol[d][driver] ?? 0, multi: isMulti(ex) }
        if (
          !best ||
          cand.deficit > best.deficit + EPS ||
          (Math.abs(cand.deficit - best.deficit) <= EPS && (
            cand.dayAmount < best.dayAmount - EPS ||
            (Math.abs(cand.dayAmount - best.dayAmount) <= EPS && (
              Number(cand.multi) > Number(best.multi) ||
              (cand.multi === best.multi && (cand.d < best.d || (cand.d === best.d && cand.i < best.i)))
            ))
          ))
        ) best = cand
      }))
      if (!best) return
      const { d, i } = best
      const ex = exs[d][i]
      sets[d][i] += 1
      dayTotal[d] += 1
      dayVol[d] = addVolume(dayVol[d], ex, 1)
      week = addVolume(week, ex, 1)
    }
  }
  const focusSet = new Set(opts.focus ?? [])
  if (focusSet.size > 0) phase(focusSet)
  phase(undefined)

  const items = exs.map((list, d) => list.map((ex, i): SplitItem => ({ exerciseId: ex.id, sets: sets[d][i], ...(isLocked[d][i] ? { manual: true } : {}) })))
  const shortfalls: Shortfall[] = MUSCLES
    .map(m => ({ muscle: m, target: targetOf(m), projected: week[m] ?? 0 }))
    .filter(s => s.projected < s.target - EPS)
    .sort((a, b) => (b.target - b.projected) - (a.target - a.projected))
  return {
    items,
    projected: week,
    shortfalls,
    over: MUSCLES.filter(m => (week[m] ?? 0) > WEEKLY_MAX + EPS),
    dayMinutes: items.map(it => estimateMinutes(it, opts.restSeconds)),
  }
}

/** メニューの週の見込みの量（部分セット数）。登録されていない種目は数えない */
export function projectedVolume(plan: SplitPlan, exercises: Exercise[]): Volume {
  const byId = new Map(exercises.map(e => [e.id, e]))
  let vol: Volume = {}
  for (const day of plan.days) for (const it of day.items) {
    const ex = byId.get(it.exerciseId)
    if (ex) vol = addVolume(vol, ex, it.sets)
  }
  return vol
}

// ---------- メニューを組む ----------

export interface BuildResult {
  plan: SplitPlan
  /** 登録済みの種目で埋められなかった枠と、カタログからの提案 */
  missing: MissingSlot[]
  projected: Volume
  shortfalls: Shortfall[]
  over: Muscle[]
  dayMinutes: number[]
  /** 曜日を割り当てたとき、同じ筋肉が連日になる並びしか作れなかった */
  backToBack: boolean
}

/**
 * 種目選び → セット数の割り振りまでをまとめてメニューにする。
 * weekdays（予定の曜日）を渡すと assignWeekdays で割り当てる（数が違えば曜日なし）。
 * 日の id は「種類 + 何番目」で決める（同じ入力なら同じ結果）。
 */
export function buildSplitPlan(
  data: AppData, catalog: CatalogItem[], today: string,
  opts: { type: SplitType; kinds: SplitDayKind[]; minutes?: number; focus?: Muscle[]; weekdays?: number[]; pinned?: string[] },
): BuildResult {
  const minutes = opts.minutes ?? SESSION_MINUTES_DEFAULT
  const focus = opts.focus && opts.focus.length > 0 ? [...new Set(opts.focus)] : undefined
  // 1日の種目数は maxItemsForMinutes から MAX_ITEMS_PER_DAY まで試し、重点の筋肉の不足 → 全体の不足が最も小さいものを選ぶ
  // （同じなら種目数の少ないほう。時間に余裕があるのに枠を削ってしまうのを避ける。設計値・暫定）
  const rest = data.restSeconds
  const base = maxItemsForMinutes(minutes, rest)
  const sets = setsCapForMinutes(minutes, rest)
  let best: { sel: ReturnType<typeof selectExercises>; alloc: Allocation; key: number[] } | undefined
  for (let m = base; m <= MAX_ITEMS_PER_DAY; m++) {
    if (m > base && m * MIN_SETS_PER_EX > sets) break
    const sel = selectExercises(opts.kinds, data.exercises, catalog, { maxItems: m, focus, pinned: opts.pinned })
    const alloc = allocateSets(
      opts.kinds.map((kind, i) => ({ kind, exerciseIds: sel.days[i] })),
      data.exercises, data.weeklyTargets, { restSeconds: rest, minutes, focus },
    )
    const gap = (list: Shortfall[]) => list.reduce((a, x) => a + (x.target - x.projected), 0)
    // 比べる順（辞書順。設計値・暫定）：週の上限を超える筋肉の数 → 週0セットの筋肉の数 → 重点の筋肉の不足 → 全体の不足の合計
    const zero = alloc.shortfalls.filter(x => x.projected <= EPS).length
    const key = [alloc.over.length, zero, gap(alloc.shortfalls.filter(x => focus?.includes(x.muscle))), gap(alloc.shortfalls)]
    const better = !best || key.some((k, i) => {
      const b = (best as NonNullable<typeof best>).key
      return k < b[i] - EPS && key.slice(0, i).every((kk, j) => Math.abs(kk - b[j]) <= EPS)
    })
    if (better) best = { sel, alloc, key }
  }
  const { sel, alloc } = best as NonNullable<typeof best>
  const assigned = opts.weekdays ? assignWeekdays(opts.kinds, opts.weekdays) : undefined
  const days: SplitDay[] = opts.kinds.map((kind, i) => ({
    id: `${kind}${i + 1}`, kind, ...(assigned ? { weekday: assigned.weekdays[i] } : {}), items: alloc.items[i],
  }))
  const plan: SplitPlan = {
    type: opts.type, days, minutes, ...(focus ? { focus } : {}), allocatedWeek: weekStart(today),
  }
  return {
    plan, missing: sel.missing, projected: alloc.projected, shortfalls: alloc.shortfalls, over: alloc.over,
    dayMinutes: alloc.dayMinutes, backToBack: assigned?.backToBack ?? false,
  }
}

// ---------- 回し方（順番）----------

const dayOfWeek = (date: string) => new Date(`${date}T00:00:00`).getDay()

/** その日の曜日が予定の日を返す補助（予定のめやす用）。なければ undefined。次にやる日は nextSplitDay で決める */
export function dayForDate(plan: SplitPlan, date: string): SplitDay | undefined {
  const w = dayOfWeek(date)
  return plan.days.find(d => d.weekday === w)
}

/**
 * 次にやるメニューの日（順番 A→B→C→A…）。保存された記録から、today より前で
 * 「最後にメニューから行った日」（splitDayId があり、完了セットが1つ以上ある記録）の次を計算する。
 * 進み具合を数として持たないので、記録を消せば自然に戻る。該当する記録がない・日が消えている場合は最初の日。
 * 今日の記録は見ない（今日の記録中に表示が次の日へ切り替わらないようにするため）。
 * 登録済みの種目が1つもない日は飛ばす。plan に日がない・どの日にも種目がなければ undefined。
 */
export function nextSplitDay(data: AppData, today: string): SplitDay | undefined {
  const plan = data.splitPlan
  if (!plan || plan.days.length === 0) return undefined
  const sessions = data.sessions.filter(s => s.date < today).sort((a, b) => b.date.localeCompare(a.date))
  for (const s of sessions) {
    for (let i = s.entries.length - 1; i >= 0; i--) {
      const e = s.entries[i]
      if (!e.splitDayId || !e.sets.some(x => x.done && x.reps > 0)) continue
      const idx = plan.days.findIndex(d => d.id === e.splitDayId)
      if (idx >= 0) return firstUsableFrom(plan, data, idx + 1)
    }
  }
  return firstUsableFrom(plan, data, 0)
}

/** 登録済みの種目が1つでもある日か（種目が1つもない日は順番で飛ばす） */
export function dayHasExercises(day: SplitDay, data: AppData): boolean {
  const ids = new Set(data.exercises.map(e => e.id))
  return day.items.some(i => ids.has(i.exerciseId))
}

/** start 番目から順に見て、種目がある最初の日（一周しても無ければ undefined） */
function firstUsableFrom(plan: SplitPlan, data: AppData, start: number): SplitDay | undefined {
  for (let k = 0; k < plan.days.length; k++) {
    const d = plan.days[(start + k) % plan.days.length]
    if (dayHasExercises(d, data)) return d
  }
  return undefined
}

/** メニューの日の、その種目のセット数（planExercise の baseSets に渡す）。なければ undefined */
export function baseSetsFor(plan: SplitPlan | undefined, dayId: string, exerciseId: string): number | undefined {
  return plan?.days.find(d => d.id === dayId)?.items.find(i => i.exerciseId === exerciseId)?.sets
}

// ---------- 週の初めの組み直し ----------

/**
 * 週の初めのセット数の組み直し（nextWeeklyTargets のあとに呼ぶ）。種目は変えず、セット数だけを変える。
 * 同じ週（allocatedWeek）には 1 回だけ動く。登録されていない種目はメニューから外す。
 */
export function reallocate(plan: SplitPlan, data: AppData, today: string): SplitPlan {
  const week = weekStart(today)
  if (plan.allocatedWeek === week) return plan
  const ids = new Set(data.exercises.map(e => e.id))
  const alloc = allocateSets(
    plan.days.map(d => {
      const items = d.items.filter(i => ids.has(i.exerciseId))
      const locked: Record<string, number> = {}
      for (const i of items) if (i.manual) locked[i.exerciseId] = i.sets
      return { kind: d.kind, exerciseIds: items.map(i => i.exerciseId), locked }
    }),
    data.exercises, data.weeklyTargets,
    { restSeconds: data.restSeconds, minutes: plan.minutes ?? SESSION_MINUTES_DEFAULT, focus: plan.focus },
  )
  return { ...plan, days: plan.days.map((d, i) => ({ ...d, items: alloc.items[i] })), allocatedWeek: week }
}

/** メニューがあれば週の初めの組み直しを行った AppData を返す（App.tsx の週の見直し用） */
export function withReallocatedPlan(data: AppData, today: string): AppData {
  return data.splitPlan ? { ...data, splitPlan: reallocate(data.splitPlan, data, today) } : data
}

/** 1回の時間の選択肢（分）（設計値・暫定） */
export const MINUTES_STEPS = [45, 60, 75, 90]

/**
 * 1回の時間を延ばせば不足が減る場合の案内。次の段以降の時間で組み直し、不足の筋肉の数が減る最初の時間を返す。
 * 延ばしても減らなければ undefined。fixed は、その時間にすると不足でなくなる筋肉。
 */
export function suggestLongerMinutes(
  data: AppData, catalog: CatalogItem[], today: string,
  opts: { type: SplitType; kinds: SplitDayKind[]; minutes: number; focus?: Muscle[]; pinned?: string[] },
): { minutes: number; fixed: Muscle[] } | undefined {
  const now = buildSplitPlan(data, catalog, today, opts).shortfalls
  if (now.length === 0) return undefined
  for (const m of MINUTES_STEPS.filter(x => x > opts.minutes)) {
    const next = buildSplitPlan(data, catalog, today, { ...opts, minutes: m }).shortfalls
    const left = new Set(next.map(x => x.muscle))
    const fixed = now.map(x => x.muscle).filter(x => !left.has(x))
    if (next.length < now.length && fixed.length > 0) return { minutes: m, fixed }
  }
  return undefined
}

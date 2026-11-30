export type BodyPart = '胸' | '背中' | '脚' | '肩' | '腕' | '腹' | 'その他'

export const BODY_PARTS: BodyPart[] = ['胸', '背中', '脚', '肩', '腕', '腹', 'その他']

/** 週ボリュームを数える単位の筋肉 */
export type Muscle =
  | '胸' | '背中' | '肩前部' | '肩側部' | '肩後部'
  | '上腕二頭筋' | '上腕三頭筋' | '大腿四頭筋' | 'ハムストリング' | '臀筋' | 'ふくらはぎ' | '腹筋'

export const MUSCLES: Muscle[] = [
  '胸', '背中', '肩前部', '肩側部', '肩後部', '上腕二頭筋', '上腕三頭筋',
  '大腿四頭筋', 'ハムストリング', '臀筋', 'ふくらはぎ', '腹筋',
]

/**
 * 種目。repMin〜repMax の範囲でレップを伸ばし、上限に届いたら increment だけ重量を上げる（ダブルプログレッション）。
 * 週ボリュームは主働筋 1 セット、補助筋 0.5 セットで数える（部分セット）。
 */
export interface Exercise {
  id: string
  name: string
  part: BodyPart
  repMin: number
  repMax: number
  /** 重量を上げるときの刻み (kg) */
  increment: number
  /** 標準のセット数 */
  sets: number
  /** 目標の残り回数 (RIR)。多関節 1〜2、単関節 0〜1 が目安 */
  targetRir: number
  primary: Muscle[]
  secondary: Muscle[]
  /** 器具。barbell のときだけプレート計算を出す。未設定は other 扱い */
  equipment?: Equipment
}

export type Equipment = 'barbell' | 'dumbbell' | 'machine' | 'bodyweight' | 'other'

export const EQUIPMENTS: { value: Equipment; label: string }[] = [
  { value: 'barbell', label: 'バーベル' },
  { value: 'dumbbell', label: 'ダンベル' },
  { value: 'machine', label: 'マシン・ケーブル' },
  { value: 'bodyweight', label: '自重' },
  { value: 'other', label: 'その他' },
]

export interface SetLog {
  weight: number
  reps: number
  done: boolean
  /** あと何回できたか (Reps In Reserve)。未入力なら目標RIRどおりとみなす */
  rir?: number
  /** セットごとのメモ（痛み・感覚など） */
  note?: string
  /**
   * 限界テストのセット。目標回数の時点で RIR を予測して rir に記録し、そのまま限界まで続けて reps に総回数を記録する。
   * 誤差 = (reps − target.reps) − rir
   */
  amrap?: boolean
  /** 動画フォーム採点の平均点（0〜100） */
  formScore?: number
}

/** 種目を終えたあとの振り返り（0〜2 の3段階） */
export interface Feedback {
  /** パンプ：0 弱い / 1 ふつう / 2 強い */
  pump?: 0 | 1 | 2
  /** きつさ：0 楽 / 1 ちょうど / 2 きつい */
  workload?: 0 | 1 | 2
  /** 前回この種目をやったあとの筋肉痛：0 なし / 1 ちょうど回復 / 2 まだ残っている */
  soreness?: 0 | 1 | 2
  /** 関節の痛みがあったか */
  joint?: boolean
}

export interface Schedule {
  /** トレーニングする曜日（0=日〜6=土） */
  days: number[]
  /** 開始時刻 HH:MM */
  time: string
}

export type TargetKind = 'first' | 'increase' | 'reps' | 'deload'

export interface Target {
  kind: TargetKind
  /** 0 は「未定（初回）」 */
  weight: number
  reps: number
  sets: number
  rir: number
  reason: string
  /** 注意表示（不調の日など）。量は変えない */
  caution?: string
  /** 最終セットを限界テスト（RIR の答え合わせ）にする */
  amrap?: boolean
}

export type Condition = 'good' | 'normal' | 'bad'

export interface Entry {
  exerciseId: string
  sets: SetLog[]
  /** このセッション開始時に提示された目標（達成率の計算に使う） */
  target?: Target
  feedback?: Feedback
  /** 分割法のメニュー（SplitPlan）の日から組んだ記録の印。メニューの日の id。手で足した記録には付けない */
  splitDayId?: string
}

export interface Session {
  id: string
  /** YYYY-MM-DD */
  date: string
  entries: Entry[]
  bodyWeight?: number
  condition?: Condition
  note?: string
  /** 今日はメニューを使わない印（「メニューを使わずに記録」を押したとき）。再読み込みしてもメニューの予定を出さない */
  noPlan?: boolean
}

/** 分割法の日の種類 */
export const SPLIT_DAY_KINDS = ['full', 'upper', 'lower', 'push', 'pull', 'legs'] as const
export type SplitDayKind = (typeof SPLIT_DAY_KINDS)[number]

/** 分割の種類（週の回数ごとの案。src/split.ts の splitOptions を参照） */
export const SPLIT_TYPES = ['full', 'upper_lower', 'full_upper_lower', 'ppl', 'upper_lower_ppl'] as const
export type SplitType = (typeof SPLIT_TYPES)[number]

export interface SplitItem {
  exerciseId: string
  /** この日のこの種目のセット数（週の初めに組み直す） */
  sets: number
  /** 下見で手で変えたセット数。true なら週の初めの組み直しで上書きしない（週の上限を超えるときだけ減らす） */
  manual?: boolean
}

export interface SplitDay {
  id: string
  kind: SplitDayKind
  /** 予定の曜日のめやす（0=日〜6=土）。未設定は曜日なし。次にやる日は曜日ではなく順番で決める */
  weekday?: number
  /** 並び順どおり（多関節 → 単関節） */
  items: SplitItem[]
}

/** 分割法のメニュー。AppData.splitPlan が未設定なら「メニューなし」 */
export interface SplitPlan {
  type: SplitType
  days: SplitDay[]
  /** 1回の時間の上限（分）。未設定は SESSION_MINUTES_DEFAULT */
  minutes?: number
  /** 重点の筋肉（不足のとき先にセットを割り振る） */
  focus?: Muscle[]
  /** セット数を最後に組み直した週の月曜日（YYYY-MM-DD） */
  allocatedWeek?: string
}

export interface AppData {
  version: 1
  exercises: Exercise[]
  sessions: Session[]
  restSeconds: number
  /** 筋肉ごとの週の目標部分セット数（10 から始めて上限 20） */
  weeklyTargets: Partial<Record<Muscle, number>>
  /** 週目標の見直し（rampWeeklyTargets）を最後に行った週の月曜日 */
  lastRampWeek?: string
  /** 休憩終了の音を鳴らすか（未設定は鳴らす） */
  sound?: boolean
  /** トレーニングの予定（曜日と時刻） */
  schedule?: Schedule
  /** 体づくりの目的：筋肉を増やす／維持／減量中／通知しない（未設定は 'gain' 扱い） */
  bodyGoal?: 'gain' | 'maintain' | 'cut' | 'off'
  /** 試験的な 3D 角度をレップの記録に残すか（未設定はオフ。採点には使わない） */
  form3d?: boolean
  /**
   * 動画フォーム採点の自分の基準（条件の良い複数レップの中央値）。キーは種目の ex.id。
   * 古い種目キー（'squat' など）のデータも残して読める（normalizeData が新形式に読み替える）
   */
  formBaselines?: Partial<Record<string, import('./form/types').PersonalBaseline>>
  /** フォーム解析の要約の履歴（新しい順、最大 200 件）。原因判定の手がかりに使う */
  formSessions?: import('./form/types').FormSessionSummary[]
  /** 帰宅後に読むための詳細レポート（新しい順、最大 20 件） */
  formReports?: SavedFormReport[]
  /** 種目ごとに最後に選んだ「効かせたい部位」の id */
  formTargets?: Record<string, string>
  /** 撮影中の音声（声かけ・終了の読み上げ）。未設定はオン */
  formVoice?: boolean
  /** 撮影に使うカメラ（最後に使ったもの）。未設定は内カメラ */
  formCamera?: 'user' | 'environment'
  /** 分割法のメニュー。未設定は「メニューなし」 */
  splitPlan?: SplitPlan
  /** 1つ前のメニュー（作り直しの取り消し用。1つだけ持つ） */
  previousSplitPlan?: SplitPlan
}

/** 保存した詳細レポート */
export interface SavedFormReport {
  id: string
  date: string
  exerciseId: string
  report: import('./form/types').FormReport
  reps: import('./form/types').RepResult[]
}

/** 各画面に渡す props */
export interface ScreenProps {
  data: AppData
  setData: (update: (prev: AppData) => AppData) => void
  /** 週のメニュー作りの画面を開く（記録・種目の画面から。'view' は今のメニューを見る・変える、'new' は組み直す） */
  onOpenSplit?: (mode: 'view' | 'new') => void
}

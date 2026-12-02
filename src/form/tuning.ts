/**
 * 動画フォーム採点の「調整の対象の定数」を、外から差し替えられるようにまとめたもの（合成ベンチの調整用）。
 *
 * 既定値（DEFAULT_TUNING）は、これまで各ファイルに直接書いてあった値と同じ。差し替えなければ動作は変わらない。
 * すべて【設計値・暫定】（論文の値ではない）。合成ベンチ（src/form/bench/tune.ts）の結果は「作り物の姿勢データでの測り方の特性」で、
 * 実機の誤差ではない。
 *
 * ここに入れないもの：臨床上の境目の値（analysis.ts の TH、SQUAT_SHALLOW_* など）。合成データで調整しない決まりを、コードの形でも守る。
 *
 * 使い方：`const T = { ...DEFAULT_TUNING, ...tuning }` を、入口（RepTracker・measureRep・refineRep・analyzeSet）で 1 回だけ作る。
 * 保存データには入れない（セッション要約・FormReport には出ない）。
 */

/** 伸びきりの基準（topPeak）の取り方：'max'＝直前の伸びきりの区間の最大値（今まで）／'p80median'＝その区間の角度の上位 20% の中央値 */
export type TopRef = 'max' | 'p80median'

export interface FormTuning {
  // --- engine.ts ---
  /** 伸びきり判定の許容角（度）。レップの開始・終了は、伸びきりの基準からこの角度以内に戻った最後・最初のコマ */
  TOP_TOLERANCE: number
  /** 外れ値対策の中央値フィルタの窓（コマ数） */
  MEDIAN_WINDOW: number
  /** 上の位置（top）からこの角度下がったらレップ開始 */
  START_DROP: number
  /** 上の位置を超えてから、伸びきりに戻るのを待つ最長時間（ミリ秒） */
  POST_WAIT_MS: number
  /** 飛びと判定された回数がこれだけ連続したら、本当に動いたとみなして受け入れる */
  SPIKE_RESYNC: number
  /** 外れ値のコマがこの回数続いたら、基準を取り直す */
  OUTLIER_STREAK_RESET: number
  // --- fill.ts ---
  /** 補間で埋める欠けの最大コマ数 */
  FILL_MAX_FRAMES: number
  /** 補間で埋める欠けの最大時間（ミリ秒） */
  FILL_MAX_MS: number
  /** 画面上の骨の長さが基準のこの倍を超えたら外れ値 */
  OUTLIER_LENGTH_RATIO: number
  /** 1 コマの飛びの判定：骨の長さのこの倍を超えて動いたら飛び */
  SPIKE_RATIO: number
  // --- rules.ts ---
  /** 「見えている」とみなす visibility の下限 */
  MIN_VISIBILITY: number
  // --- measure.ts ---
  /** 最下点の前後これだけのコマ数以内に推定のコマがあれば、最下点は推定 */
  BOTTOM_NEAR_FRAMES: number
  /** 推定のコマの割合による確信度の下げ幅（確信度 ×(1 − この値×割合)） */
  ESTIMATED_PENALTY: number
  /** 奥側で代用したコマの確信度の係数 */
  MIRRORED_FACTOR: number
  /** 体節長の安定度：セット内の中央値に対する比がこの範囲に入るコマを「安定」とする */
  STABLE_MIN: number
  STABLE_MAX: number
  // --- analysis.ts ---
  /** この信頼度未満のレップは、減点・崩れの判定に使わない */
  MIN_CONFIDENCE: number
  /** 推定のコマの割合がこれ以上のレップは、安全に関わる崩れを出さない */
  SAFETY_MAX_ESTIMATED: number
  // --- 新規（最下点・テンポ。TOP_REF・TOP_TOL_K の既定は「今の動作」と同じ。BOTTOM_FIT_MS だけ調整して採用）---
  /**
   * 最下点の決め直し：レップ確定後、谷（生の最小のコマ）の前後このミリ秒のコマに 2 次式を当てはめて、頂点を最下点にする。
   * 0 なら決め直さない（改修前の動作）。既定は 200（設計値・暫定）。0 より大きいとき、開始・終了も移動中央値（5 コマ）で整えた系列で決め直す
   */
  BOTTOM_FIT_MS: number
  /** 伸びきりの基準の取り方（TopRef） */
  TOP_REF: TopRef
  /** 許容角をノイズに比例させる係数：tol = max(TOP_TOLERANCE, TOP_TOL_K × 伸びきりの区間の角度のノイズ SD)。0 なら TOP_TOLERANCE のまま */
  TOP_TOL_K: number
  // --- 後半（bench・pulldown の計測方法、heel-lift・hip-rise、隠れでの数え）。既定はすべて「今の動作」と同じ（オフ）---
  /** bench・pulldown：信頼度の体節長の安定度を前腕だけで見る（上腕は奥行きで縮むので推定の失敗と見なさない）。false なら上腕・前腕の両方 */
  STABILITY_FOREARM: boolean
  /** bench・pulldown：数えと深さを、バーの高さ（肩から手首の縦距離 ÷ 伸びきりの値）で測る。false なら肘の角度 */
  BAR_COUNT: boolean
  /** BAR_COUNT のとき、テンポ（下ろす・上げる秒数）の開始・終了だけを肘の 2D の角度の系列から出し直す（数え・最下点はバーの高さのまま） */
  BAR_TEMPO_ELBOW: boolean
  /** heel-lift：かかとの上昇が「この時間（ミリ秒）続いた量」だけを数える。0 なら従来（最大値） */
  HEEL_HOLD_MS: number
  /** heel-lift：しきい値の下限を Z × 立位で推定したゆれ（SD）にする。0 なら一般のしきい値だけ */
  HEEL_Z: number
  /** hip-rise：腰の上昇が「この時間（ミリ秒）続いた量」だけを数える。0 なら従来（最大値） */
  HIP_HOLD_MS: number
  /** hip-rise：しきい値の下限を Z × 最下点付近のゆれ（SD）にする。0 なら一般のしきい値だけ */
  HIP_Z: number
  /** 手前の主関節が見えないコマで、奥側で角度を出して数えを続ける（MIRROR_KEYS の種目だけ） */
  MIRROR_LIVE: boolean
  /** 主関節が見えないコマで、代わりの信号（腰の高さ・体幹の傾き・バーの高さ）から数えを続ける。角度を出せないレップは「回数のみ」 */
  FALLBACK_COUNT: boolean
}

export const DEFAULT_TUNING: Readonly<FormTuning> = Object.freeze({
  TOP_TOLERANCE: 3,
  MEDIAN_WINDOW: 3,
  START_DROP: 10,
  POST_WAIT_MS: 1000,
  SPIKE_RESYNC: 4,
  OUTLIER_STREAK_RESET: 8,
  FILL_MAX_FRAMES: 6,
  FILL_MAX_MS: 200,
  OUTLIER_LENGTH_RATIO: 1.15,
  SPIKE_RATIO: 0.5,
  MIN_VISIBILITY: 0.5,
  BOTTOM_NEAR_FRAMES: 3,
  ESTIMATED_PENALTY: 0.5,
  MIRRORED_FACTOR: 0.7,
  STABLE_MIN: 0.85,
  STABLE_MAX: 1.15,
  MIN_CONFIDENCE: 0.6,
  SAFETY_MAX_ESTIMATED: 0.2,
  // 設計値・暫定：合成ベンチ g2 の tune・val・ood で 0 → 200（200ms）。論文の値ではない（bench-results/tune-*-BOTTOM_FIT_MS-*）
  BOTTOM_FIT_MS: 200,
  TOP_REF: 'max',
  TOP_TOL_K: 0,
  STABILITY_FOREARM: false,
  BAR_COUNT: false,
  BAR_TEMPO_ELBOW: false,
  HEEL_HOLD_MS: 250,
  HEEL_Z: 4,
  HIP_HOLD_MS: 0,
  HIP_Z: 0,
  MIRROR_LIVE: false,
  FALLBACK_COUNT: false,
})

/** 既定値に、差し替えを重ねる（undefined の項目は既定のまま） */
export function resolveTuning(tuning?: Partial<FormTuning>): FormTuning {
  if (!tuning) return DEFAULT_TUNING as FormTuning
  const out: FormTuning = { ...DEFAULT_TUNING }
  for (const k of Object.keys(tuning) as (keyof FormTuning)[]) {
    const v = tuning[k]
    if (v !== undefined) (out as unknown as Record<string, unknown>)[k] = v
  }
  return out
}

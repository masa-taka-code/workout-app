/**
 * レップ確定後の最下点・開始・終了の決め直し（純粋関数）。数えの判定（リアルタイム）には使わない。
 *
 * 背景：ノイズのある角度の系列の「最小値」は、真の谷より深く出る（下ぶれ）。腕の種目は画面上で体節が短く、同じ座標のノイズでも
 * 角度のノイズが大きいので、偏りが大きい。確定後は谷の前後のコマが使えるので、谷の近くに放物線を当てはめて頂点を最下点にする。
 * 数値の区別：すべて【設計値・暫定】（論文の値ではない。合成ベンチで調整する）。
 */
import { median } from './measure'

export interface TimedAngle {
  t: number
  a: number
}

/** 設計値・暫定：底が平ら（止めがある）とみなすための、谷の値からの幅（度）と、その幅に収まる最短の長さ（ミリ秒） */
export const PLATEAU_DEG = 1
export const PLATEAU_MIN_MS = 200
/** 放物線の当てはめに必要な最小のコマ数 */
const FIT_MIN_POINTS = 4

/** 中心の移動中央値（窓 w は奇数。端は使える範囲で） */
export function movingMedian(xs: number[], w: number): number[] {
  const h = w >> 1
  return xs.map((_, i) => median(xs.slice(Math.max(0, i - h), Math.min(xs.length, i + h + 1))) as number)
}

/** 上位 20% の中央値（最低 1 つ）。伸びきりの基準の頑健な値 */
export function p80median(xs: number[]): number | undefined {
  if (xs.length === 0) return undefined
  const s = [...xs].sort((a, b) => b - a)
  const n = Math.max(1, Math.ceil(s.length * 0.2))
  return median(s.slice(0, n))
}

/**
 * 系列のノイズの SD（頑健）。隣り合うコマの差の 1.4826×MAD ÷ √2（ゆっくりした変化を除く）。コマが 6 未満なら undefined。
 */
export function noiseSd(xs: number[]): number | undefined {
  if (xs.length < 6) return undefined
  const d: number[] = []
  for (let i = 1; i < xs.length; i++) d.push(xs[i] - xs[i - 1])
  const m = median(d) as number
  const mad = median(d.map(v => Math.abs(v - m))) as number
  return (1.4826 * mad) / Math.SQRT2
}

/** 3 元連立方程式（クラメル）。特異なら undefined */
function solve3(m: number[][], b: number[]): number[] | undefined {
  const det = (a: number[][]) =>
    a[0][0] * (a[1][1] * a[2][2] - a[1][2] * a[2][1]) - a[0][1] * (a[1][0] * a[2][2] - a[1][2] * a[2][0]) + a[0][2] * (a[1][0] * a[2][1] - a[1][1] * a[2][0])
  const d = det(m)
  if (!Number.isFinite(d) || Math.abs(d) < 1e-12) return undefined
  return [0, 1, 2].map(c => det(m.map((row, r) => row.map((v, k) => (k === c ? b[r] : v)))) / d)
}

/**
 * 最下点の決め直し。series は確定後のレップのコマ（時刻ミリ秒・主角度）、minT は生の最小のコマの時刻。
 * 1. 生の最小のコマの前後 windowMs ミリ秒のコマに 2 次式を最小二乗で当てはめる。頂点が窓の中にあり、上に開く（2 次の係数 > 0）なら、
 *    頂点の値と時刻を最下点にする。そうでなければ、中心の移動中央値（5 コマ）の最小で代える。
 * 2. 谷の値 + PLATEAU_DEG 以内のコマが PLATEAU_MIN_MS 以上続く（止めがある）ときは、その区間の中央の時刻を最下点の時刻にする。
 * コマが足りなければ undefined（呼び出し側は今の値のまま）。
 */
export function fitBottom(series: TimedAngle[], minT: number, windowMs: number): { angle: number; t: number } | undefined {
  if (windowMs <= 0 || series.length < FIT_MIN_POINTS) return undefined
  let i0 = 0
  for (let i = 0; i < series.length; i++) if (Math.abs(series[i].t - minT) < Math.abs(series[i0].t - minT)) i0 = i
  const t0 = series[i0].t
  const win = series.filter(p => Math.abs(p.t - t0) <= windowMs)
  if (win.length < FIT_MIN_POINTS) return undefined
  // 当てはめ：a(u) = c0 + c1 u + c2 u²（u は t0 からの秒）
  let s0 = 0, s1 = 0, s2 = 0, s3 = 0, s4 = 0, y0 = 0, y1 = 0, y2 = 0
  for (const p of win) {
    const u = (p.t - t0) / 1000
    s0 += 1; s1 += u; s2 += u * u; s3 += u ** 3; s4 += u ** 4
    y0 += p.a; y1 += p.a * u; y2 += p.a * u * u
  }
  const c = solve3([[s0, s1, s2], [s1, s2, s3], [s2, s3, s4]], [y0, y1, y2])
  let angle: number
  let t: number
  const lim = windowMs / 1000
  const vertex = c && c[2] > 0 ? -c[1] / (2 * c[2]) : undefined
  if (c && vertex !== undefined && Math.abs(vertex) <= lim) {
    angle = c[0] - (c[1] * c[1]) / (4 * c[2])
    t = t0 + vertex * 1000
  } else {
    const sm = movingMedian(series.map(p => p.a), 5)
    let j = i0
    for (let i = 0; i < series.length; i++) if (Math.abs(series[i].t - t0) <= windowMs && sm[i] < sm[j]) j = i
    angle = sm[j]
    t = series[j].t
  }
  // 止めがある（底が平ら）ときは、谷の値 + PLATEAU_DEG 以内のコマの区間の中央を最下点の時刻にする
  const amin = series[i0].a
  let lo = i0
  let hi = i0
  while (lo > 0 && series[lo - 1].a <= amin + PLATEAU_DEG) lo--
  while (hi < series.length - 1 && series[hi + 1].a <= amin + PLATEAU_DEG) hi++
  if (series[hi].t - series[lo].t >= PLATEAU_MIN_MS) t = (series[lo].t + series[hi].t) / 2
  return { angle, t }
}

/**
 * 開始・終了の決め直し。角度の系列を中心の移動中央値（5 コマ）で整えた上で、最下点から前に向かって「伸びきり − tol 以上」だった最後のコマ
 * を開始、後ろに向かって最初のコマを終了とする。見つからなければその側は undefined（今の値のまま）。
 */
export function reboundBounds(
  series: TimedAngle[], minT: number, ref: number, tol: number,
): { startT?: number; endT?: number } {
  if (series.length < 3) return {}
  const sm = movingMedian(series.map(p => p.a), 5)
  let j = 0
  for (let i = 0; i < series.length; i++) if (Math.abs(series[i].t - minT) < Math.abs(series[j].t - minT)) j = i
  const lim = ref - tol
  const out: { startT?: number; endT?: number } = {}
  for (let i = j; i >= 0; i--) if (sm[i] >= lim) { out.startT = series[i].t; break }
  for (let i = j; i < series.length; i++) if (sm[i] >= lim) { out.endT = series[i].t; break }
  return out
}

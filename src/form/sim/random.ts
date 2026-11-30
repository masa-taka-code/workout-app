/**
 * 試験専用：乱数の道具（合成ベンチ用。アプリのコードからは import しない）。
 * 乱数の種は「名前空間・生成器のバージョン・種目・セル番号・セット番号」から決め、
 * セットの中でも「体格・テンポ・カメラ・ノイズ・隠れ・崩れ」の流れを別々にする
 * （ある因子を変えても、ほかの因子の乱数が変わらない＝対応のある比較ができる）。
 */
import { mulberry32 } from '../synthetic'

export { mulberry32 }
export type Rng = () => number

/** 文字列・数値の並びから 32bit のハッシュを作る（FNV-1a ＋ 仕上げの混ぜ） */
export function hash32(...parts: (string | number)[]): number {
  let h = 2166136261 >>> 0
  const s = parts.join('|')
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 16777619) >>> 0
  }
  h ^= h >>> 16
  h = Math.imul(h, 0x85ebca6b) >>> 0
  h ^= h >>> 13
  h = Math.imul(h, 0xc2b2ae35) >>> 0
  h ^= h >>> 16
  return h >>> 0
}

/** セットの種から、名前つきの乱数の流れを作る */
export function stream(base: number, name: string): Rng {
  return mulberry32(hash32(base, name))
}

export const uniform = (r: Rng, a: number, b: number): number => a + (b - a) * r()
export const chance = (r: Rng, p: number): boolean => r() < p
export const clamp = (x: number, a: number, b: number): number => Math.min(b, Math.max(a, x))
export function pick<T>(r: Rng, xs: readonly T[]): T {
  return xs[Math.min(xs.length - 1, Math.floor(r() * xs.length))]
}
export const randInt = (r: Rng, a: number, b: number): number => a + Math.floor(r() * (b - a + 1))

/** 正規分布（Box–Muller） */
export function gauss(r: Rng): number {
  const u = Math.max(r(), 1e-12)
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * r())
}

/** 自由度 3 の t 分布を分散 1 にそろえたもの（裾の重いノイズ。分布外の生成器で使う） */
export function studentT3(r: Rng): number {
  const z = gauss(r)
  const c = gauss(r) ** 2 + gauss(r) ** 2 + gauss(r) ** 2
  return z / Math.sqrt(Math.max(c, 1e-9) / 3) / Math.sqrt(3)
}

/** ポアソン分布（小さい平均用） */
export function poisson(r: Rng, lambda: number): number {
  if (lambda <= 0) return 0
  const l = Math.exp(-lambda)
  let k = 0
  let p = 1
  do {
    k++
    p *= r()
  } while (p > l && k < 50)
  return k - 1
}

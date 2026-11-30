/** 試験専用：3 次元ベクトルの小さな道具（体の座標 u＝前、v＝上、w＝左） */
export type Vec = [number, number, number]

export const RAD = Math.PI / 180

export const add = (a: Vec, b: Vec): Vec => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
export const sub = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
export const scale = (a: Vec, k: number): Vec => [a[0] * k, a[1] * k, a[2] * k]
export const dot = (a: Vec, b: Vec): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
export const norm = (a: Vec): number => Math.hypot(a[0], a[1], a[2])
export function normalize(a: Vec): Vec {
  const n = norm(a)
  return n < 1e-12 ? [0, 1, 0] : [a[0] / n, a[1] / n, a[2] / n]
}

/** 点 b を頂点とする、a-b-c の内角（度） */
export function angleAt(a: Vec, b: Vec, c: Vec): number {
  const v1 = sub(a, b)
  const v2 = sub(c, b)
  const n = norm(v1) * norm(v2)
  if (n < 1e-12) return 180
  return Math.acos(clamp1(dot(v1, v2) / n)) / RAD
}

function clamp1(x: number): number {
  return Math.min(1, Math.max(-1, x))
}

/** 2 つの方向ベクトルのなす角（度） */
export function angleBetween(a: Vec, b: Vec): number {
  const n = norm(a) * norm(b)
  if (n < 1e-12) return 0
  return Math.acos(clamp1(dot(a, b) / n)) / RAD
}

/**
 * 2 本の骨（太もも・すね）の 2 関節 IK：足首 a・股関節 h の位置から、骨の長さを保つ膝の位置を返す。
 * pole は膝が出る向き（水平な前向きなど）
 */
export function legIK(a: Vec, h: Vec, thigh: number, shin: number, pole: Vec): Vec {
  const axis = sub(h, a)
  const D = norm(axis)
  const ax: Vec = D < 1e-9 ? [0, 1, 0] : scale(axis, 1 / D)
  const dd = Math.min(thigh + shin - 1e-6, Math.max(Math.abs(thigh - shin) + 1e-6, D))
  const x = (shin * shin - thigh * thigh + dd * dd) / (2 * dd)
  const hgt = Math.sqrt(Math.max(0, shin * shin - x * x))
  const perpRaw = sub(pole, scale(ax, dot(pole, ax)))
  const perp = norm(perpRaw) < 1e-9 ? ([1, 0, 0] as Vec) : normalize(perpRaw)
  return add(a, add(scale(ax, x), scale(perp, hgt)))
}

/**
 * 肘の内角 theta（度）から前腕の向きを出す。upperDir は肩→肘の向き（単位ベクトル）、
 * planeRef は肘が曲がる側（前腕が向かう側）の目安の向き
 */
export function forearmDir(upperDir: Vec, thetaDeg: number, planeRef: Vec): Vec {
  const e = scale(upperDir, -1) // 肘→肩
  const nRaw = sub(planeRef, scale(e, dot(planeRef, e)))
  const n = norm(nRaw) < 1e-9 ? normalize(sub([0, 1, 0], scale(e, e[1]))) : normalize(nRaw)
  const th = thetaDeg * RAD
  return add(scale(e, Math.cos(th)), scale(n, Math.sin(th)))
}

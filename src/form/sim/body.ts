/**
 * 試験専用：体格・柔軟性の乱数。
 * 数値はすべて【設計値・暫定】。身長に対する体節の比は教科書の値（Winter／Drillis-Contini の表）を目安にしたもので、
 * 本文は未確認（仕様 1.1 節）。
 */
import type { GenMode } from './types'
import { chance, clamp, gauss, uniform } from './random'
import type { Rng } from './random'

export interface BodyV2 {
  /** 身長（m） */
  H: number
  thigh: number
  shin: number
  upperArm: number
  forearm: number
  /** 股関節中点〜肩中点 */
  torso: number
  shoulderW: number
  hipW: number
  /** 肩中点から鼻までの上・前（m） */
  noseUp: number
  noseFwd: number
  /** 足首の高さ（m） */
  ankleV: number
  /** 足首からかかと・つま先までの水平距離（m） */
  heelBack: number
  toeFwd: number
  /** 足首の背屈の上限に対応する、すねの前傾の上限（度。squat・bss） */
  shinLeanMax: number
  /** 腰の幅に対する足幅の倍率（1.0〜1.8） */
  stance: number
  /** つま先の外向き（度、0〜30） */
  toeOut: number
}

/** 比のゆらぎ：A は ±6%（SD、±12% で打ち切り）、B は ±10%（±25% で打ち切り）＋偏った体型 */
function ratio(r: Rng, base: number, mode: GenMode): number {
  const sd = mode === 'A' ? 0.06 : 0.12
  const cap = mode === 'A' ? 0.12 : 0.25
  return base * (1 + clamp(sd * gauss(r), -cap, cap))
}

export function makeBody(r: Rng, mode: GenMode): BodyV2 {
  let H = uniform(r, 1.5, 1.95)
  // 分布外：子ども寄り、脚の長い人の偏った分布
  const legBias = mode === 'B' ? (chance(r, 0.15) ? uniform(r, 1.08, 1.18) : chance(r, 0.15) ? uniform(r, 0.85, 0.92) : 1) : 1
  if (mode === 'B' && chance(r, 0.1)) H = uniform(r, 1.25, 1.5)
  const thigh = H * ratio(r, 0.245, mode) * legBias
  const shin = H * ratio(r, 0.246, mode) * legBias
  const upperArm = H * ratio(r, 0.186, mode)
  const forearm = H * ratio(r, 0.146, mode)
  const torso = H * ratio(r, 0.288, mode)
  const shoulderW = H * clamp(uniform(r, 0.2, 0.26) * (1 + 0.03 * gauss(r)), 0.17, 0.3)
  const hipW = H * clamp(uniform(r, 0.09, 0.12) * (1 + 0.03 * gauss(r)), 0.08, 0.14)
  return {
    H, thigh, shin, upperArm, forearm, torso, shoulderW, hipW,
    noseUp: 0.115 * H, noseFwd: 0.035 * H,
    ankleV: 0.045 * H, heelBack: 0.05 * (H / 1.75), toeFwd: 0.15 * (H / 1.75),
    shinLeanMax: uniform(r, 25, 45),
    stance: uniform(r, 1.0, 1.8),
    toeOut: uniform(r, 0, 30),
  }
}

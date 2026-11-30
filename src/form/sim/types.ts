/** 試験専用：合成ベンチの共通の型 */
import type { FormExerciseKey } from '../types'
import type { Vec } from './vec'

export type Ex = FormExerciseKey
export type { Vec }

/** 生成器のモード：A＝調整・確認用の分布、B＝分布外（模型の形を変えたもの） */
export type GenMode = 'A' | 'B'

export const JOINT_NAMES = [
  'nose', 'shoulderL', 'shoulderR', 'elbowL', 'elbowR', 'wristL', 'wristR',
  'hipL', 'hipR', 'kneeL', 'kneeR', 'ankleL', 'ankleR', 'heelL', 'heelR', 'toeL', 'toeR',
] as const
export type JointName = (typeof JOINT_NAMES)[number]
export type Joints3D = Record<JointName, Vec>

/** MediaPipe の点の番号 */
export const LM_OF: Record<JointName, number> = {
  nose: 0, shoulderL: 11, shoulderR: 12, elbowL: 13, elbowR: 14, wristL: 15, wristR: 16,
  hipL: 23, hipR: 24, kneeL: 25, kneeR: 26, ankleL: 27, ankleR: 28, heelL: 29, heelR: 30, toeL: 31, toeR: 32,
}

/** 左右を入れ替えた関節名 */
export function otherSide(j: JointName): JointName {
  if (j === 'nose') return j
  return (j.endsWith('L') ? j.slice(0, -1) + 'R' : j.slice(0, -1) + 'L') as JointName
}

export type Smoothing = 'none' | 'weak' | 'strong' | 'kalman'
export type ShapeKind = 'cos' | 'minjerk' | 'sticking' | 'asym'
export type SideLabel = 'left' | 'right'

/** 1 レップごとの動かし方（崩れの注入・疲労の反映後） */
export interface RepParams {
  idx: number
  /** 伸びた側の主関節の角度（度） */
  top: number
  /** 最下点（主関節が最小）の角度の目標（度）。疲労・崩れ（浅い）を反映済み */
  min: number
  eccS: number
  conS: number
  holdBottom: number
  holdTop: number
  /** 崩れの注入量（そのレップに注入するものだけ入る。意味は faults.ts） */
  f: Record<string, number>
}

/** 体格・柔軟性以外のセットごとの動きの癖（種目ごとに使うものだけ入る） */
export type Style = Record<string, number>

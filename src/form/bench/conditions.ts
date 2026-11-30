/**
 * 試験専用：ベンチの条件（セル）・規模・名前空間。
 *
 * 標準（npm run bench）：9 種目 × 24 セル × 100 セット。セル 24 ＝ 固定 10（基準 1 ＋ 因子を 1 つずつ端に振る 9）＋
 * ランダム 14（全因子を同時に振り、因子を記録して後で層別する）。
 * 名前空間：tune（調整用。何度でも回してよい）／val（確認用。候補 1 つにつき 1 回）／ood（分布外。最後に 1 回だけ）。
 * ood は「模型の形」を変えた生成器 B（scene.ts の mode B）で、24 セルすべてを B の分布から引く（固定セルの上書きは使わない）。
 * 乱数の種は seedOf(名前空間, 生成器のバージョン, 種目, セル番号, セット番号)。
 */
import type { Ex } from '../sim/types'
import type { FactorOverrides } from '../sim/scene'

export const EXERCISES: Ex[] = ['squat', 'bench', 'curl', 'rdl', 'ohp', 'lateral', 'pulldown', 'ohext', 'bss']
export const NAMESPACES = ['tune', 'val', 'ood'] as const
export type Namespace = (typeof NAMESPACES)[number]

export interface BenchScale {
  name: 'quick' | 'standard'
  setsPerCell: number
}
export const SCALES: Record<'quick' | 'standard', BenchScale> = {
  quick: { name: 'quick', setsPerCell: 10 },
  standard: { name: 'standard', setsPerCell: 100 },
}

export interface CellDef {
  id: number
  name: string
  kind: 'fixed' | 'random'
  /** 固定セルの因子の上書き（種目によって変わるものがあるので関数） */
  overrides: (ex: Ex) => FactorOverrides
}

const BARBELL: Ex[] = ['squat', 'bench', 'rdl', 'ohp']

/** 基準のセル：真横・30fps・平滑化 弱・隠れなし・三脚・ノイズ中。左右・体格・テンポ・崩れは乱数のまま */
const BASE = (): FactorOverrides => ({
  phiDev: 0, mirrored: false, camHeight: 0.9, camDist: 2.6, roll: 0, pitchExtra: 0, vfov: 60, aspect: 0.75, fps: 30,
  dropRate: 0, jitterMs: 0, handheldDeg: 0, tiltErr: 0, tiltAvailable: true,
  sigmaC: 0.004, sigmaW: 0.001, tauMs: 150, smoothing: 'weak', speedK: 0.2, lite: false, visNear: 0.95, visFar: 0.7,
  failRate: 0, failMeanLen: 6, spikeRate: 0.005, swapBase: 0, driftLambda: 0, confidentWrongP: 0.3,
  worldXY: 0.02, worldZ: 0.05, worldTauMs: 300, worldScale: 1, worldFault: 'none',
  occlusion: false, limbR: 0.06, plateDia: 0, posts: 0, nReps: 8, hipFwd: 0.01, hipUp: 0.01, kneeFwd: 0, elbowFwd: 0,
})

const fixed = (id: number, name: string, extra: (ex: Ex) => FactorOverrides): CellDef => ({
  id, name, kind: 'fixed', overrides: ex => ({ ...BASE(), ...extra(ex) }),
})

export const CELLS: CellDef[] = [
  fixed(0, 'base', () => ({})),
  fixed(1, 'phi15', () => ({ phiDev: 15 })),
  fixed(2, 'phi44', () => ({ phiDev: 44 })),
  fixed(3, 'front', ex => ({ phiDev: ex === 'lateral' ? -90 : 90 })),
  fixed(4, 'fps60', () => ({ fps: 60 })),
  fixed(5, 'noise-high', () => ({ sigmaC: 0.006, sigmaW: 0.002, tauMs: 300, speedK: 0.4, lite: true })),
  fixed(6, 'smooth-none', () => ({ smoothing: 'none' })),
  fixed(7, 'smooth-strong', () => ({ smoothing: 'strong' })),
  fixed(8, 'occluded', ex => ({ occlusion: true, plateDia: BARBELL.includes(ex) ? 0.45 : 0, posts: 2, limbR: 0.07, confidentWrongP: 0.4 })),
  fixed(9, 'outliers', () => ({ spikeRate: 0.03, swapBase: 3, driftLambda: 1.5, failRate: 0.1, failMeanLen: 8 })),
  ...Array.from({ length: 14 }, (_, k): CellDef => ({ id: 10 + k, name: `random${k + 1}`, kind: 'random', overrides: () => ({}) })),
]

/** 名前空間とセルから、そのセルの因子の上書きを決める（ood はすべてランダム） */
export function overridesFor(ns: string, cell: CellDef, ex: Ex): FactorOverrides {
  if (ns.startsWith('ood')) return {}
  return cell.overrides(ex)
}

/**
 * 試験専用：崩れの注入と正解ラベル（仕様 3 章）。
 * 崩れごとに「大きさ」を 1 つの数（3D の真の値）で入れ、レップごとに 4 段階でラベルを付ける：
 *   なし（注入なしで良い側）／軽い（注入したが境目より十分良い側）／境目（境界 ±δ）／はっきり（境界より悪い側に δ 以上）。
 * 境界はアプリのしきい値ではなく「意図した臨床上の目安」（設計値・暫定。誤差の余裕を引く前の値）。
 * 境目のレップは適合率・再現率から外す（metrics 側）。
 */
import type { Ex, GenMode, RepParams } from './types'
import { clamp, pick, uniform } from './random'
import type { Rng } from './random'

export type FaultLevel = 'none' | 'mild' | 'borderline' | 'clear'
export const LEVELS: FaultLevel[] = ['none', 'mild', 'borderline', 'clear']

export interface FaultDef {
  ex: Ex | 'all'
  code: string
  /** 量の名前と単位（表示用） */
  quantity: string
  boundary: number
  delta: number
  /** 1＝値が大きいほど悪い、−1＝小さいほど悪い */
  dir: 1 | -1
  safety?: boolean
  /** 正面撮影のときだけ判定する崩れ */
  frontOnly?: boolean
  /** 注入する値の範囲 */
  lo: number
  hi: number
}

export const FAULT_DEFS: FaultDef[] = [
  { ex: 'squat', code: 'shallow', quantity: '最下点の膝屈曲(度)', boundary: 90, delta: 8, dir: -1, lo: 50, hi: 125 },
  { ex: 'squat', code: 'forward-lean', quantity: '体幹の前傾の最大(度)', boundary: 60, delta: 5, dir: 1, lo: 45, hi: 85 },
  { ex: 'squat', code: 'heel-lift', quantity: 'かかとの上昇(脚長比)', boundary: 0.03, delta: 0.01, dir: 1, lo: 0, hi: 0.07 },
  { ex: 'squat', code: 'knee-valgus', quantity: '膝の外反(度)', boundary: 10, delta: 4, dir: 1, safety: true, frontOnly: true, lo: 0, hi: 25 },
  { ex: 'bench', code: 'shallow', quantity: '最下点の肘の内角(度)', boundary: 100, delta: 8, dir: 1, lo: 60, hi: 130 },
  { ex: 'bench', code: 'hip-rise', quantity: '腰の上昇(胴長比)', boundary: 0.05, delta: 0.02, dir: 1, safety: true, lo: 0, hi: 0.12 },
  { ex: 'bench', code: 'bar-drift', quantity: '手首の前後のずれ(前腕比)', boundary: 0.25, delta: 0.08, dir: 1, lo: 0, hi: 0.5 },
  { ex: 'rdl', code: 'knee-bend', quantity: '最下点の膝の内角(度)', boundary: 130, delta: 6, dir: -1, lo: 95, hi: 165 },
  { ex: 'rdl', code: 'shallow-hinge', quantity: '股関節屈曲の低下(度、1 レップ目比)', boundary: 15, delta: 5, dir: 1, lo: 0, hi: 35 },
  { ex: 'ohp', code: 'lean-back', quantity: '後傾の増加(度)', boundary: 15, delta: 5, dir: 1, safety: true, lo: 0, hi: 30 },
  { ex: 'ohp', code: 'shallow', quantity: '最下点の肘屈曲(度)', boundary: 70, delta: 8, dir: -1, lo: 40, hi: 115 },
  { ex: 'lateral', code: 'swing', quantity: '体幹の振れ(度)', boundary: 15, delta: 5, dir: 1, lo: 0, hi: 30 },
  { ex: 'pulldown', code: 'swing', quantity: '体幹の振れ(度)', boundary: 20, delta: 5, dir: 1, lo: 0, hi: 40 },
  { ex: 'pulldown', code: 'partial-top', quantity: '上の肘の内角(度)', boundary: 150, delta: 6, dir: -1, lo: 120, hi: 175 },
  { ex: 'ohext', code: 'shallow', quantity: '最下点の肘屈曲(度)', boundary: 90, delta: 8, dir: -1, lo: 60, hi: 140 },
  { ex: 'ohext', code: 'elbow-drift', quantity: '上腕の前後の振れ(度)', boundary: 25, delta: 6, dir: 1, lo: 0, hi: 45 },
  { ex: 'bss', code: 'shallow', quantity: '前脚の膝屈曲(度)', boundary: 90, delta: 8, dir: -1, lo: 50, hi: 125 },
  { ex: 'curl', code: 'partial-bottom', quantity: '下の肘の内角(度)', boundary: 150, delta: 6, dir: -1, lo: 120, hi: 168 },
  { ex: 'curl', code: 'partial-top', quantity: '上の肘の内角(度)', boundary: 60, delta: 6, dir: 1, lo: 25, hi: 95 },
  { ex: 'curl', code: 'swing', quantity: '体幹の振れ(度)', boundary: 15, delta: 5, dir: 1, lo: 0, hi: 30 },
  { ex: 'curl', code: 'elbow-forward', quantity: '上腕の前後の振れ(度)', boundary: 25, delta: 6, dir: 1, lo: 0, hi: 50 },
  { ex: 'all', code: 'fast-down', quantity: '下ろす秒数(s)', boundary: 1.0, delta: 0.2, dir: -1, lo: 0.4, hi: 1.7 },
  { ex: 'all', code: 'rom-drop', quantity: '可動域の比(1 レップ目比)', boundary: 0.85, delta: 0.04, dir: -1, lo: 0.5, hi: 1.0 },
]

export function faultDefsFor(ex: Ex): FaultDef[] {
  return FAULT_DEFS.filter(d => d.ex === ex || d.ex === 'all')
}

/** 値から 4 段階のラベルを決める。injected はそのレップにその崩れを注入したか */
export function levelOf(def: FaultDef, value: number, injected: boolean): FaultLevel {
  const d = (value - def.boundary) * def.dir
  if (d > def.delta) return 'clear'
  if (Math.abs(d) <= def.delta) return 'borderline'
  return injected ? 'mild' : 'none'
}

export interface FaultItem {
  def: FaultDef
  cls: FaultLevel
  target: number
  reps: number[]
}

export interface FaultPlan {
  items: FaultItem[]
  /** 安全に関わる崩れを意図して入れた（サンプルを増やすための追加）セットか。入れなかったセットは自然な分布（g1 と同じ作り方） */
  boosted?: boolean
}

/** g2：安全に関わる崩れ（hip-rise・lean-back・knee-valgus）のサンプルを増やすために、そのセットに強制で入れる確率（設計値・暫定） */
export const SAFETY_BOOST_P = 0.6
/** 正面でしか判定しない安全の崩れ（knee-valgus）は、正面のセルが 1 つしかないので強めに入れる */
export const SAFETY_BOOST_P_FRONT = 0.9

/** 目標値を、段階（軽い・境目・はっきり）に合わせて引く */
function drawTarget(r: Rng, def: FaultDef, cls: FaultLevel): number {
  const { boundary: b, delta: d, dir } = def
  let v: number
  if (cls === 'clear') v = b + dir * d * uniform(r, 1.2, 3.0)
  else if (cls === 'borderline') v = b + d * uniform(r, -0.9, 0.9)
  else v = b - dir * d * uniform(r, 1.5, 3.5)
  return clamp(v, def.lo, def.hi)
}

/**
 * 1 セットの崩れの計画：0〜2 個。範囲は全レップ／後半だけ／1 レップだけ。
 * g2：安全に関わる崩れがある種目では、先に別の乱数 1 つで「強制で入れるか」を決める。入れないセットは、g1 と同じ流れ
 * （＝自然な分布）で計画する。入れるセットは、安全の崩れを 1 つ入れ（段階は 軽い 25%・はっきり 75%）、残りを自然に 0〜1 個足す。
 */
export function planFaults(r: Rng, ex: Ex, n: number, _mode: GenMode, front: boolean, boostRng?: Rng): FaultPlan {
  void _mode
  const pool = faultDefsFor(ex).filter(d => front || !d.frontOnly)
  const safePool = pool.filter(d => d.safety)
  let boosted = false
  let forced: FaultDef | undefined
  if (boostRng && safePool.length > 0) {
    const frontSafe = safePool.some(d => d.frontOnly)
    if (boostRng() < (frontSafe ? SAFETY_BOOST_P_FRONT : SAFETY_BOOST_P)) {
      forced = pick(boostRng, safePool)
      boosted = true
    }
  }
  const items: FaultItem[] = []
  const place = (def: FaultDef, cls: 'mild' | 'borderline' | 'clear'): FaultItem => {
    const target = drawTarget(r, def, cls)
    // 1 レップ目との比で決まる崩れは、2 レップ目以降にだけ入れる
    const relative = def.code === 'rom-drop' || def.code === 'shallow-hinge'
    const first = relative ? 1 : 0
    const sc = r()
    let reps: number[] = []
    if (sc < 0.4 && !relative) reps = Array.from({ length: n }, (_, i) => i)
    else if (sc < 0.7) reps = Array.from({ length: n }, (_, i) => i).filter(i => i >= Math.max(first, Math.ceil(n / 2)))
    else reps = [first + Math.floor(r() * Math.max(1, n - first))]
    if (reps.length === 0) reps = [n - 1]
    return { def, cls, target, reps }
  }
  if (forced) {
    pool.splice(pool.indexOf(forced), 1)
    items.push(place(forced, boostRng!() < 0.25 ? 'mild' : 'clear'))
    const extra = r() < 0.5 ? 0 : 1
    for (let k = 0; k < extra && pool.length > 0; k++) {
      const def = pick(r, pool)
      pool.splice(pool.indexOf(def), 1)
      items.push(place(def, pick(r, ['mild', 'borderline', 'clear'] as const)))
    }
    return { items, boosted }
  }
  const u = r()
  const count = u < 0.4 ? 0 : u < 0.8 ? 1 : 2
  for (let k = 0; k < count && pool.length > 0; k++) {
    const def = pick(r, pool)
    pool.splice(pool.indexOf(def), 1)
    const cls = pick(r, ['mild', 'borderline', 'clear'] as const)
    items.push(place(def, cls))
  }
  return { items, boosted }
}

/** 計画をレップのパラメータに反映する（レップごとの崩れの注入量 f と、深さ・テンポの変更） */
export function applyFaults(reps: RepParams[], plan: FaultPlan, ex: Ex): void {
  const base = reps[0]
  for (const it of plan.items) {
    const { code } = it.def
    for (const i of it.reps) {
      const rp = reps[i]
      if (!rp) continue
      const t = it.target
      rp.f[`inj:${code}`] = 1
      switch (`${ex}:${code}`) {
        case 'squat:shallow': case 'bss:shallow': rp.min = 180 - t; break
        case 'squat:forward-lean': rp.f.forwardLean = t; break
        case 'squat:heel-lift': rp.f.heelLift = t; break
        case 'squat:knee-valgus': rp.f.valgus = t; break
        case 'bench:shallow': rp.min = t; break
        case 'bench:hip-rise': rp.f.hipRise = t; break
        case 'bench:bar-drift': rp.f.barDrift = t; break
        case 'rdl:knee-bend': rp.f.kneeBottom = t; break
        case 'rdl:shallow-hinge': rp.min = base.min + t; break
        case 'ohp:lean-back': rp.f.leanBack = t; break
        case 'ohp:shallow': case 'ohext:shallow': rp.min = 180 - t; break
        case 'lateral:swing': case 'pulldown:swing': case 'curl:swing': rp.f.swing = t; break
        case 'pulldown:partial-top': case 'curl:partial-bottom': rp.top = t; break
        case 'ohext:elbow-drift': case 'curl:elbow-forward': rp.f.armSwing = t; break
        case 'curl:partial-top': rp.min = t; break
        default: break
      }
      if (code === 'fast-down') rp.eccS = t
      if (code === 'rom-drop') rp.min = rp.top - t * (base.top - base.min)
    }
  }
}


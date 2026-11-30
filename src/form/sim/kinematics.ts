/**
 * 試験専用：9 種目の運動模型（3D の関節位置を体の座標で返す）。
 * 体の座標：u＝前、v＝上、w＝左（体の左が +w）。足首が u=0、床が v=0。
 * 主関節の角度の軌跡 θ(p) = top − p·(top − min) を決め、ほかの関節は「つり合い」などの条件から決める。
 * 数値はすべて【設計値・暫定】（仕様 2 章）。bench・pulldown は上腕を矢状面の外へ開く（投影の誤差を測るため）。
 */
import type { BodyV2 } from './body'
import { angleAt, angleBetween, forearmDir, legIK, normalize, add, sub, scale, RAD } from './vec'
import type { Ex, GenMode, JointName, Joints3D, RepParams, Style, Vec } from './types'
import { JOINT_NAMES } from './types'
import { chance, clamp, uniform } from './random'
import type { Rng } from './random'

// ---------------------------------------------------------------------------
// セットごとの動きの癖
// ---------------------------------------------------------------------------

export function drawStyle(ex: Ex, r: Rng, _mode: GenMode): Style {
  void _mode
  const u = (a: number, b: number) => uniform(r, a, b)
  switch (ex) {
    case 'squat':
      return { top: u(170, 178), min: u(50, 110), shinCoef: u(0.25, 0.4), barBack: u(0, 0.05), barDrop: u(0, 0.05), uFoot: u(0.05, 0.08) }
    case 'bench':
      return { top: u(172, 178), min: u(70, 110), flare: u(45, 80), fa: u(-10, 10), bridge: u(0, 0.1), drop: u(0, 1) }
    case 'curl':
      return { top: u(158, 172), min: u(30, 60), lean0: u(0, 5), arm0: u(-5, 5), single: chance(r, 0.3) ? 1 : 0, only: -1 }
    case 'rdl':
      return { top: u(170, 178), min: u(70, 120), kneeBottom: u(150, 165), shinBottom: u(0, 10), barUp: 0 }
    case 'ohp':
      return { top: u(170, 178), min: u(60, 90), flare: u(10, 30), fa: u(-10, 10), lb0: u(0, 8) }
    case 'lateral':
      return { top: 180 - u(0, 15), min: 180 - u(70, 100), elbow: u(155, 175), lagMs: u(0, 100), asym: u(0, 10) }
    case 'pulldown':
      return { top: u(160, 178), min: u(60, 90), grip: u(40, 75), leanBack: u(10, 30) }
    case 'ohext':
      return { top: u(165, 178), min: u(40, 70), fwd: u(0, 20) }
    case 'bss':
      return { top: 175, min: u(70, 110), shinBottom: u(10, 35), lean0: u(5, 10), lean1: u(10, 40), benchDist: u(0.6, 0.8), frontNear: chance(r, 0.5) ? 1 : 0, toe: u(0, 12) }
  }
}

// ---------------------------------------------------------------------------
// 部品
// ---------------------------------------------------------------------------

function blank(): Joints3D {
  const o = {} as Joints3D
  for (const j of JOINT_NAMES) o[j] = [0, 0, 0]
  return o
}

/** 足（かかと・つま先）：足の向きは前から外向きに toeDeg 回した向き。heelV はかかとの高さ */
function placeFoot(J: Joints3D, b: BodyV2, sg: 1 | -1, ankle: Vec, toeDeg: number, heelV = 0) {
  const t = toeDeg * RAD
  const dir: Vec = [Math.cos(t), 0, sg * Math.sin(t)]
  const tag = sg === 1 ? 'L' : 'R'
  J[`ankle${tag}` as JointName] = ankle
  J[`heel${tag}` as JointName] = [ankle[0] - dir[0] * b.heelBack, heelV, ankle[2] - dir[2] * b.heelBack]
  J[`toe${tag}` as JointName] = [ankle[0] + dir[0] * b.toeFwd, 0, ankle[2] + dir[2] * b.toeFwd]
}

/**
 * 矢状面で、足首から「すねの前傾 s・膝の内角 thetaK」で上へ組み、股関節の位置（u, v）を返す。
 * 膝は股関節の位置から 3D の IK で決める（骨の長さを保ち、膝は toeDeg 外向きの方へ出す）
 */
function legFromAnkle(
  b: BodyV2, sg: 1 | -1, ankle: Vec, wHip: number, thetaK: number, sDeg: number, toeDeg: number,
): { hip: Vec; knee: Vec } {
  const s = sDeg * RAD
  const f = (180 - thetaK) * RAD
  const kx = b.shin * Math.sin(s)
  const ky = b.shin * Math.cos(s)
  const hx = kx + b.thigh * Math.sin(s - f)
  const hy = ky + b.thigh * Math.cos(s - f)
  const D2 = b.shin ** 2 + b.thigh ** 2 - 2 * b.shin * b.thigh * Math.cos(thetaK * RAD)
  const dw = wHip - ankle[2]
  const hu = Math.sqrt(Math.max(0, D2 - hy * hy - dw * dw))
  const hip: Vec = [ankle[0] + (hx >= 0 ? hu : -hu), ankle[1] + hy, wHip]
  const t = toeDeg * RAD
  const pole: Vec = [Math.cos(t), 0, sg * Math.sin(t)]
  const knee = legIK(ankle, hip, b.thigh, b.shin, pole)
  return { hip, knee }
}

/** 頭と肩：股関節の中点 H・体幹の前傾 tauDeg（前が正）・左右の傾き sideDeg（左が正）から肩・鼻を置く */
function placeTrunk(J: Joints3D, b: BodyV2, hipMid: Vec, tauDeg: number, sideDeg = 0) {
  const t = tauDeg * RAD
  const sd = sideDeg * RAD
  const dir: Vec = normalize([Math.sin(t) * Math.cos(sd), Math.cos(t) * Math.cos(sd), Math.sin(sd)])
  const sm = add(hipMid, scale(dir, b.torso))
  const sw = b.shoulderW / 2
  // 肩の線は体幹の左右方向（w）
  J.shoulderL = [sm[0], sm[1], sm[2] + sw]
  J.shoulderR = [sm[0], sm[1], sm[2] - sw]
  // 鼻：体幹の向きの延長上（首・頭）。前傾が大きいときは頭を少し起こす
  const ht = t * 0.6
  J.nose = [sm[0] + b.noseUp * Math.sin(ht) + b.noseFwd * Math.cos(ht), sm[1] + b.noseUp * Math.cos(ht) - b.noseFwd * Math.sin(ht), sm[2]]
}

/** 肩 → 上腕の向き dir → 肘 → 前腕の向き fd → 手首 */
function placeArm(J: Joints3D, b: BodyV2, tag: 'L' | 'R', upperDir: Vec, theta: number, planeRef: Vec) {
  const sh = J[`shoulder${tag}` as JointName]
  const el = add(sh, scale(upperDir, b.upperArm))
  const fd = forearmDir(upperDir, theta, planeRef)
  J[`elbow${tag}` as JointName] = el
  J[`wrist${tag}` as JointName] = add(el, scale(fd, b.forearm))
}

/**
 * 前腕の向き ŵ と肘の内角 θ を決め、肩の位置から肘・手首を出す（bench・ohp・pulldown 用）。
 * 肩−肘 = 上腕の長さ × (cosθ ŵ + sinθ r̂)。r̂ は肘から肩へ向かう水平方向
 */
function placeArmFromForearm(J: Joints3D, b: BodyV2, tag: 'L' | 'R', theta: number, wHat: Vec, rHat: Vec) {
  const sh = J[`shoulder${tag}` as JointName]
  const th = theta * RAD
  const sMinusE = scale(add(scale(wHat, Math.cos(th)), scale(rHat, Math.sin(th))), b.upperArm)
  const el = sub(sh, sMinusE)
  J[`elbow${tag}` as JointName] = el
  J[`wrist${tag}` as JointName] = add(el, scale(wHat, b.forearm))
}

const sgOf = (tag: 'L' | 'R'): 1 | -1 => (tag === 'L' ? 1 : -1)

// ---------------------------------------------------------------------------
// 種目ごとの姿勢
// ---------------------------------------------------------------------------

export interface KinInput {
  /** 主関節の進み具合 0〜1 */
  p: number
  /** サイドレイズの右腕の進み具合（位相差を入れたもの）。なければ p */
  pR?: number
  /** レップの中の経過 0〜1（振れの位相） */
  frac: number
  rep: RepParams
}

const mainAt = (rp: RepParams, p: number) => rp.top - p * (rp.top - rp.min)

function squatPose(b: BodyV2, st: Style, rp: RepParams, p: number): Joints3D {
  const J = blank()
  const th = mainAt(rp, p)
  const hw = b.hipW / 2
  const wA = hw * b.stance
  const s = Math.min(b.shinLeanMax, st.shinCoef * Math.max(0, 175 - th))
  const heelH = (rp.f.heelLift ?? 0) * (b.thigh + b.shin) * p
  const hipMid: Vec = [0, 0, 0]
  for (const tag of ['L', 'R'] as const) {
    const sg = sgOf(tag)
    const ankle: Vec = [0, b.ankleV + 0.75 * heelH, sg * wA]
    const { hip, knee } = legFromAnkle(b, sg, ankle, sg * hw, th, s, b.toeOut)
    placeFoot(J, b, sg, ankle, b.toeOut, heelH)
    J[`hip${tag}` as JointName] = hip
    J[`knee${tag}` as JointName] = knee
    hipMid[0] += hip[0] / 2
    hipMid[1] += hip[1] / 2
  }
  // つり合い：バー（肩の少し後ろ・下）が足の中央の真上に来るように体幹の前傾を解く
  const sinTau = (st.uFoot + st.barBack - hipMid[0]) / b.torso
  let tau = Math.asin(clamp(sinTau, -0.3, 0.98)) / RAD
  const target = rp.f.forwardLean
  if (target !== undefined) {
    // 最下点（p=1）のつり合いの前傾を超える分を、p に比例して足す（最大の前傾が target になる）
    const bottom = squatBalanceTau(b, st, rp)
    tau += Math.max(0, target - bottom) * p
  }
  placeTrunk(J, b, hipMid, tau)
  // 膝の内側への倒れ込み（外反）：p に比例して両膝を内へ
  if (rp.f.valgus !== undefined) {
    const dw = (rp.f.valgus * RAD) / (1 / b.thigh + 1 / b.shin)
    J.kneeL = [J.kneeL[0], J.kneeL[1], J.kneeL[2] - dw * p]
    J.kneeR = [J.kneeR[0], J.kneeR[1], J.kneeR[2] + dw * p]
  }
  // バーを担ぐ姿勢：肘は下、手首は肩の前
  const sm = shoulderMid(J)
  for (const tag of ['L', 'R'] as const) {
    const sg = sgOf(tag)
    J[`elbow${tag}` as JointName] = [sm[0] - 0.03, sm[1] - 0.22 * (b.H / 1.75), sg * (b.shoulderW / 2 + 0.02)]
    J[`wrist${tag}` as JointName] = [sm[0] + 0.1, sm[1] - 0.03, sg * (b.shoulderW / 2 + 0.08)]
  }
  return J
}

/** 最下点（p=1）での、つり合いだけで決まる体幹の前傾（度） */
function squatBalanceTau(b: BodyV2, st: Style, rp: RepParams): number {
  const th = rp.min
  const s = Math.min(b.shinLeanMax, st.shinCoef * Math.max(0, 175 - th))
  const hw = b.hipW / 2
  const wA = hw * b.stance
  const heelH = (rp.f.heelLift ?? 0) * (b.thigh + b.shin)
  const ankle: Vec = [0, b.ankleV + 0.75 * heelH, wA]
  const { hip } = legFromAnkle(b, 1, ankle, hw, th, s, b.toeOut)
  return Math.asin(clamp((st.uFoot + st.barBack - hip[0]) / b.torso, -0.3, 0.98)) / RAD
}

const shoulderMid = (J: Joints3D): Vec => [(J.shoulderL[0] + J.shoulderR[0]) / 2, (J.shoulderL[1] + J.shoulderR[1]) / 2, (J.shoulderL[2] + J.shoulderR[2]) / 2]
export const hipMidOf = (J: Joints3D): Vec => [(J.hipL[0] + J.hipR[0]) / 2, (J.hipL[1] + J.hipR[1]) / 2, (J.hipL[2] + J.hipR[2]) / 2]

function benchPose(b: BodyV2, st: Style, rp: RepParams, p: number): Joints3D {
  const J = blank()
  const th = mainAt(rp, p)
  const benchTop = 0.45
  const shV = benchTop + 0.07
  const hw = b.hipW / 2
  const sw = b.shoulderW / 2
  // 腰：肩より bridge だけ低い。腰の持ち上がり（hip-rise）は p が小さい（上げる側）ほど大きい
  const rise = (rp.f.hipRise ?? 0) * b.torso * (1 - p)
  const hipV = shV - st.bridge + rise
  const hipU = -b.torso * 0.98
  for (const tag of ['L', 'R'] as const) {
    const sg = sgOf(tag)
    J[`shoulder${tag}` as JointName] = [0, shV, sg * sw]
    J[`hip${tag}` as JointName] = [hipU, hipV, sg * hw]
    const ankle: Vec = [hipU - 0.4 * (b.H / 1.75), b.ankleV, sg * hw * 1.3]
    placeFoot(J, b, sg, ankle, 10, 0)
    J[`knee${tag}` as JointName] = legIK(ankle, J[`hip${tag}` as JointName], b.thigh, b.shin, [0, 1, 0])
    // 前腕はほぼ鉛直（前後に fa 度）。bar-drift は前腕の傾きを変えて手首の前後を 1 レップ目とずらす
    const drift = rp.f.barDrift ?? 0
    const faDeg = st.fa + (drift > 0 ? (Math.asin(clamp(drift * 0.9, 0, 0.95)) / RAD) : 0)
    const fa = faDeg * RAD
    const wHat: Vec = [Math.sin(fa), Math.cos(fa), 0]
    const al = st.flare * RAD
    const rHat: Vec = [Math.cos(al), 0, -sg * Math.sin(al)]
    placeArmFromForearm(J, b, tag, th, wHat, rHat)
  }
  J.nose = [0.22 * (b.H / 1.75), benchTop + 0.1, 0]
  return J
}

function curlPose(b: BodyV2, st: Style, rp: RepParams, p: number, frac: number): Joints3D {
  const J = blank()
  const th = mainAt(rp, p)
  const legs = standingLegs(J, b, 0, 1.0)
  const swing = rp.f.swing ?? 0
  const tau = st.lean0 + swing * Math.sin(Math.PI * frac) // 振れ：レップの中で 0 → swing → 0（range=swing）
  placeTrunk(J, b, legs, tau)
  const armSwing = rp.f.armSwing ?? 0
  // 上腕の前後の振れ：range=armSwing（前へ。レップの中で 0 → armSwing → 0）
  const a = (st.arm0 + armSwing * Math.sin(Math.PI * frac)) * RAD
  const upper: Vec = [Math.sin(a), -Math.cos(a), 0]
  for (const tag of ['L', 'R'] as const) {
    // 片手のとき（only が 0 か 1）は、動かす側（only=1 なら左）だけが動く。もう一方は下げたまま
    const still = st.only >= 0 && (tag === 'L') !== (st.only === 1)
    placeArm(J, b, tag, upper, still ? 172 : th, [1, 0, 0])
  }
  return J
}

/** 立位の脚（膝をほぼ伸ばす）。hipMid を返す */
function standingLegs(J: Joints3D, b: BodyV2, sDeg: number, stanceMul: number, thetaK = 177): Vec {
  const hw = b.hipW / 2
  const wA = hw * Math.max(stanceMul, 1)
  const hipMid: Vec = [0, 0, 0]
  for (const tag of ['L', 'R'] as const) {
    const sg = sgOf(tag)
    const ankle: Vec = [0, b.ankleV, sg * wA]
    const { hip, knee } = legFromAnkle(b, sg, ankle, sg * hw, thetaK, sDeg, 8)
    placeFoot(J, b, sg, ankle, 8, 0)
    J[`hip${tag}` as JointName] = hip
    J[`knee${tag}` as JointName] = knee
    hipMid[0] += hip[0] / 2
    hipMid[1] += hip[1] / 2
  }
  return hipMid
}

function rdlPose(b: BodyV2, st: Style, rp: RepParams, p: number): Joints3D {
  const th = mainAt(rp, p) // 股関節の内角（肩-股関節-膝）
  const kneeTop = 176
  const thetaK = kneeTop - p * (kneeTop - (rp.f.kneeBottom ?? st.kneeBottom))
  const hw = b.hipW / 2
  const wA = hw * 1.2
  const build = (sDeg: number) => {
    const j = blank()
    const hm: Vec = [0, 0, 0]
    for (const tag of ['L', 'R'] as const) {
      const sg = sgOf(tag)
      const ankle: Vec = [0, b.ankleV, sg * wA]
      const { hip, knee } = legFromAnkle(b, sg, ankle, sg * hw, thetaK, sDeg, 8)
      placeFoot(j, b, sg, ankle, 8, 0)
      j[`hip${tag}` as JointName] = hip
      j[`knee${tag}` as JointName] = knee
      hm[0] += hip[0] / 2
      hm[1] += hip[1] / 2
    }
    // 股関節の内角 th から体幹の前傾を出す：hip→knee の向き（鉛直上からの角度 kAng）から th を引いた向きが hip→shoulder
    const k = sub(j.kneeL, j.hipL)
    const kAng = Math.atan2(k[0], k[1]) / RAD
    placeTrunk(j, b, hm, wrap180(kAng - th))
    return j
  }
  // バーが足の中央（u=0.06 m）の真上を通るように、すねの前傾（0〜14°）を二分探索で解く（解がなければ近い方）
  let lo = 0
  let hi = 14
  const err = (s: number) => shoulderMid(build(s))[0] - 0.06
  const elo = err(lo)
  const ehi = err(hi)
  let sBest: number
  if (elo * ehi < 0) {
    for (let i = 0; i < 12; i++) {
      const mid = (lo + hi) / 2
      if (elo * err(mid) <= 0) hi = mid
      else lo = mid
    }
    sBest = (lo + hi) / 2
  } else sBest = Math.abs(elo) < Math.abs(ehi) ? lo : hi
  const J = build(sBest)
  // 腕は肩から鉛直に下がる
  for (const tag of ['L', 'R'] as const) placeArm(J, b, tag, [0, -1, 0], 178, [1, 0, 0])
  return J
}

function wrap180(x: number): number {
  let y = x
  while (y > 180) y -= 360
  while (y < -180) y += 360
  return y
}

function ohpPose(b: BodyV2, st: Style, rp: RepParams, p: number, frac: number): Joints3D {
  const J = blank()
  const th = mainAt(rp, p)
  const legs = standingLegs(J, b, 0, 1.0)
  // 体幹の後傾：開始時 lb0。押す局面で lean-back の分だけ増える（レップの中央で最大）
  const extra = (rp.f.leanBack ?? 0) * Math.sin(Math.PI * (1 - p))
  void frac
  placeTrunk(J, b, legs, -(st.lb0 + extra))
  for (const tag of ['L', 'R'] as const) {
    const sg = sgOf(tag)
    const fa = st.fa * RAD
    const wHat: Vec = [Math.sin(fa), Math.cos(fa), 0]
    const fl = st.flare * RAD
    const rHat: Vec = [-Math.cos(fl), 0, -sg * Math.sin(fl)]
    placeArmFromForearm(J, b, tag, th, wHat, rHat)
  }
  return J
}

function lateralPose(b: BodyV2, st: Style, rp: RepParams, p: number, pR: number, frac: number): Joints3D {
  const J = blank()
  const legs = standingLegs(J, b, 0, 1.0)
  // 体幹の振れ（左右へ。レップの中で range=swing の往復）
  const swing = rp.f.swing ?? 0
  placeTrunk(J, b, legs, 2, swing * (Math.sin(2 * Math.PI * frac) / 2))
  for (const tag of ['L', 'R'] as const) {
    const sg = sgOf(tag)
    const pp = tag === 'L' ? p : pR
    // 主関節 = 180 − 外転。右腕は左より asym 度だけ低い位置までしか上がらない
    const th = rp.top - pp * (rp.top - rp.min) + (tag === 'R' ? st.asym * pp : 0)
    const abd = (180 - th) * RAD
    const upper: Vec = [0, -Math.cos(abd), sg * Math.sin(abd)]
    placeArm(J, b, tag, upper, st.elbow, [1, 0, 0])
  }
  return J
}

function pulldownPose(b: BodyV2, st: Style, rp: RepParams, p: number, frac: number): Joints3D {
  const J = blank()
  const th = mainAt(rp, p)
  const hw = b.hipW / 2
  // 座位：太ももは水平（パッドで固定）、足は床。座面の高さはすねの長さに合わせる
  const seatV = b.ankleV + b.shin * 0.97
  const hipMid: Vec = [0, seatV, 0]
  for (const tag of ['L', 'R'] as const) {
    const sg = sgOf(tag)
    const hip: Vec = [0, seatV, sg * hw]
    const knee: Vec = [b.thigh, seatV, sg * hw * 1.1]
    const du = Math.sqrt(Math.max(0, b.shin ** 2 - (seatV - b.ankleV) ** 2))
    const ankle: Vec = [b.thigh - du, b.ankleV, sg * hw * 1.1]
    J[`hip${tag}` as JointName] = hip
    J[`knee${tag}` as JointName] = knee
    placeFoot(J, b, sg, ankle, 8, 0)
  }
  const swing = rp.f.swing ?? 0
  const back = st.leanBack + swing * Math.sin(Math.PI * frac)
  placeTrunk(J, b, hipMid, -back)
  for (const tag of ['L', 'R'] as const) {
    const sg = sgOf(tag)
    const gm = st.grip * RAD
    const rHat: Vec = [-Math.cos(gm), 0, -sg * Math.sin(gm)]
    placeArmFromForearm(J, b, tag, th, [0, 1, 0], rHat)
  }
  return J
}

function ohextPose(b: BodyV2, st: Style, rp: RepParams, p: number, frac: number): Joints3D {
  const J = blank()
  const th = mainAt(rp, p)
  const legs = standingLegs(J, b, 0, 1.0)
  placeTrunk(J, b, legs, 2)
  const drift = rp.f.armSwing ?? 0
  const a = (st.fwd + drift * Math.sin(Math.PI * frac)) * RAD
  const upper: Vec = [Math.sin(a), Math.cos(a), 0]
  for (const tag of ['L', 'R'] as const) placeArm(J, b, tag, upper, th, [-1, 0, 0])
  return J
}

function bssPose(b: BodyV2, st: Style, rp: RepParams, p: number): Joints3D {
  const J = blank()
  const th = mainAt(rp, p)
  const hw = b.hipW / 2
  // 前脚の側：frontNear=1 なら左（L）が前脚（scene.ts が、手前の側に合わせて 1 か 0 に決める）
  const frontTag: 'L' | 'R' = st.frontNear === 1 ? 'L' : 'R'
  const rearTag: 'L' | 'R' = frontTag === 'L' ? 'R' : 'L'
  const fs = sgOf(frontTag)
  const rs = sgOf(rearTag)
  const s = st.shinBottom * p + 2
  const ankleF: Vec = [0, b.ankleV, fs * hw * 1.1]
  const { hip, knee } = legFromAnkle(b, fs, ankleF, fs * hw, th, s, st.toe)
  placeFoot(J, b, fs, ankleF, st.toe, 0)
  J[`hip${frontTag}` as JointName] = hip
  J[`knee${frontTag}` as JointName] = knee
  // 後ろ脚：足の甲を後ろのベンチ（高さ 0.45 m）に載せる
  const hipR: Vec = [hip[0], hip[1], rs * hw]
  const benchV = 0.45
  const ankleR: Vec = [-st.benchDist, benchV + 0.04, rs * hw * 1.1]
  J[`hip${rearTag}` as JointName] = hipR
  // 後ろ足が届かない場合は、足首を届く位置まで寄せる
  const reach = b.thigh + b.shin - 0.01
  const d = Math.hypot(hipR[0] - ankleR[0], hipR[1] - ankleR[1], hipR[2] - ankleR[2])
  if (d > reach) ankleR[0] = hipR[0] - Math.sqrt(Math.max(0, reach ** 2 - (hipR[1] - ankleR[1]) ** 2 - (hipR[2] - ankleR[2]) ** 2))
  J[`knee${rearTag}` as JointName] = legIK(ankleR, hipR, b.thigh, b.shin, [-0.3, -1, 0])
  const rt = rearTag
  J[`ankle${rt}` as JointName] = ankleR
  J[`heel${rt}` as JointName] = [ankleR[0] + 0.05, benchV + 0.02, ankleR[2]]
  J[`toe${rt}` as JointName] = [ankleR[0] - 0.14 * (b.H / 1.75), benchV + 0.02, ankleR[2]]
  const hipMid: Vec = [hip[0], hip[1], 0]
  const tau = st.lean0 + (st.lean1 - st.lean0) * p
  placeTrunk(J, b, hipMid, tau)
  // 腕はダンベルを持って鉛直に下げる
  for (const tag of ['L', 'R'] as const) placeArm(J, b, tag, [0, -1, 0], 178, [1, 0, 0])
  return J
}

// ---------------------------------------------------------------------------
// 公開の関数
// ---------------------------------------------------------------------------

export function jointsAt(ex: Ex, b: BodyV2, st: Style, inp: KinInput): Joints3D {
  const { p, frac, rep } = inp
  switch (ex) {
    case 'squat': return squatPose(b, st, rep, p)
    case 'bench': return benchPose(b, st, rep, p)
    case 'curl': return curlPose(b, st, rep, p, frac)
    case 'rdl': return rdlPose(b, st, rep, p)
    case 'ohp': return ohpPose(b, st, rep, p, frac)
    case 'lateral': return lateralPose(b, st, rep, p, inp.pR ?? p, frac)
    case 'pulldown': return pulldownPose(b, st, rep, p, frac)
    case 'ohext': return ohextPose(b, st, rep, p, frac)
    case 'bss': return bssPose(b, st, rep, p)
  }
}

/** 主関節（アプリが測る角度）の 3D の内角（度）。lateral は 180 − 外転（左右の大きい方）。side は測る側 */
export function mainAngle(ex: Ex, J: Joints3D, tag: 'L' | 'R'): number {
  const g = (n: string) => J[`${n}${tag}` as JointName]
  switch (ex) {
    case 'squat': case 'bss': return angleAt(g('hip'), g('knee'), g('ankle'))
    case 'rdl': return angleAt(g('shoulder'), g('hip'), g('knee'))
    case 'lateral': {
      const ab = (t: 'L' | 'R') => angleBetween(sub(J[`hip${t}` as JointName], J[`shoulder${t}` as JointName]), sub(J[`elbow${t}` as JointName], J[`shoulder${t}` as JointName]))
      return 180 - Math.max(ab('L'), ab('R'))
    }
    default: return angleAt(g('shoulder'), g('elbow'), g('wrist'))
  }
}

/** 体幹の鉛直からの傾き（度）：股関節の中点 → 肩の中点 */
export function trunkLean3D(J: Joints3D): number {
  const hm = hipMidOf(J)
  const sm = shoulderMid(J)
  return angleBetween(sub(sm, hm), [0, 1, 0])
}

/** 膝の外反（度。内への倒れ込みが正）：正面（v-w 平面）で、膝が股関節-足首の線から内へずれた量 */
export function valgus3D(J: Joints3D, tag: 'L' | 'R'): number {
  const sg = sgOf(tag)
  const hip = J[`hip${tag}` as JointName]
  const knee = J[`knee${tag}` as JointName]
  const ankle = J[`ankle${tag}` as JointName]
  const x = (q: Vec) => q[2] * sg // 外向きが正
  const t = (knee[1] - ankle[1]) / (hip[1] - ankle[1] || 1e-9)
  const xl = x(ankle) + t * (x(hip) - x(ankle))
  const off = x(knee) - xl
  return -(Math.atan2(off, knee[1] - ankle[1]) + Math.atan2(off, hip[1] - knee[1])) / RAD
}

/** バー（プレートを付ける棒）の中心。付けない種目は undefined。squat は肩の後ろ・下、ほかは両手首の中点 */
export function barCenter(ex: Ex, J: Joints3D, st: Style): Vec | undefined {
  if (ex === 'squat') {
    const sm = shoulderMid(J)
    return [sm[0] - st.barBack, sm[1] - st.barDrop, 0]
  }
  if (ex === 'bench' || ex === 'rdl' || ex === 'ohp') return [(J.wristL[0] + J.wristR[0]) / 2, (J.wristL[1] + J.wristR[1]) / 2, 0]
  return undefined
}

/** 種目ごとの、体を支える床以外の構造物（ベンチの箱）。u の範囲と高さ・幅（体の座標） */
export function benchBox(ex: Ex, b: BodyV2, st: Style): { u0: number; u1: number; w: number; h: number } | undefined {
  if (ex === 'bench') return { u0: -b.torso - 0.3, u1: 0.3, w: 0.15, h: 0.45 }
  if (ex === 'bss') return { u0: -st.benchDist - 0.35, u1: -st.benchDist + 0.25, w: 0.2, h: 0.45 }
  return undefined
}

/** 測る側（アプリが主関節に使う側）。bss は前脚の側、それ以外は手前の側（ラベルは L が +w） */
export function mainTag(ex: Ex, st: Style, nearTag: 'L' | 'R'): 'L' | 'R' {
  if (ex !== 'bss') return nearTag
  return st.frontNear === 1 ? 'L' : 'R'
}


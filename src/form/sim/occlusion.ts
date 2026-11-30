/**
 * 試験専用：隠れ（体どうし・プレート・ベンチ・ラックの柱）を、画像上の幾何で決める。
 * 隠れの割合 o（0〜1）は、奥にある点が手前の物の「ふち」からどれだけ内側にいるかで連続的に出す。
 * 数値はすべて【設計値・暫定】（仕様 1.3 節）。画面外は noise.ts が位置から決める。
 */
import type { JointName } from './types'
import { JOINT_NAMES } from './types'
import type { Projected } from './camera'
import type { Vec } from './vec'

export interface OcclusionCfg {
  /** 体の太さ（円柱の半径 m、0.05〜0.08）。0 なら体による隠れを計算しない */
  limbR: number
  /** プレートの直径（m）。0＝なし */
  plateDia: number
  /** ラックの柱の画像上の位置（画面中心からの x、高さ単位）と本数 */
  posts: number[]
  /** ベンチの箱を使うか（bench・bss） */
  bench: boolean
  /** 手前の体側 */
  nearTag: 'L' | 'R'
  /** カメラの向き yaw（ラジアン）。プレートの見かけの幅に使う */
  yawRad: number
  /** 隠れを全部切る（基準のセル） */
  enabled: boolean
}

export interface OcclusionGeom {
  f: number
  distM: number
  /** 体の座標 → 画像（このフレームのカメラ）への投影 */
  project: (p: Vec) => Projected
  /** 手前の人体の点以外の構造物：バーの中心とベンチの箱 */
  barCenter?: Vec
  box?: { u0: number; u1: number; w: number; h: number }
}

type Pt = { x: number; y: number }

/** 点 p と線分 a-b の距離 */
function segDist(p: Pt, a: Pt, b: Pt): number {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const l2 = dx * dx + dy * dy
  const t = l2 < 1e-12 ? 0 : Math.min(1, Math.max(0, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2))
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy))
}

const clamp01 = (x: number) => Math.min(1, Math.max(0, x))

/** 関節ごとの隠れの割合（JOINT_NAMES の順） */
export function occlusionAt(cfg: OcclusionCfg, P: Record<JointName, Projected>, g: OcclusionGeom): number[] {
  const out = JOINT_NAMES.map(() => 0)
  if (!cfg.enabled) return out
  const near = cfg.nearTag
  const far = near === 'L' ? 'R' : 'L'
  const n = (name: string) => `${name}${near}` as JointName
  const pt = (j: JointName): Pt => ({ x: P[j].xh, y: P[j].yh })
  const hm = (name: 'hip' | 'shoulder'): { p: Pt; Z: number } => {
    const a = P[`${name}L` as JointName]
    const b = P[`${name}R` as JointName]
    return { p: { x: (a.xh + b.xh) / 2, y: (a.yh + b.yh) / 2 }, Z: (a.Z + b.Z) / 2 }
  }

  // 1. 体どうし：手前の体節（円柱）の後ろにある奥側の点
  if (cfg.limbR > 0) {
    const caps: { a: Pt; b: Pt; Z: number; r: number }[] = []
    const seg = (j1: JointName, j2: JointName, r: number) => caps.push({ a: pt(j1), b: pt(j2), Z: (P[j1].Z + P[j2].Z) / 2, r })
    seg(n('hip'), n('knee'), cfg.limbR * 1.3)
    seg(n('knee'), n('ankle'), cfg.limbR)
    seg(n('shoulder'), n('elbow'), cfg.limbR * 0.9)
    seg(n('elbow'), n('wrist'), cfg.limbR * 0.8)
    const h = hm('hip')
    const s = hm('shoulder')
    caps.push({ a: h.p, b: s.p, Z: (h.Z + s.Z) / 2, r: 0.12 })
    JOINT_NAMES.forEach((jn, k) => {
      if (jn === 'nose' || !jn.endsWith(far)) return
      const q = P[jn]
      const jr = (0.03 * g.f) / q.Z
      for (const c of caps) {
        if (q.Z < c.Z + 0.02) continue
        const rimg = (c.r * g.f) / c.Z
        const d = segDist({ x: q.xh, y: q.yh }, c.a, c.b)
        out[k] = Math.max(out[k], clamp01((rimg + jr - d) / (2 * jr)))
      }
    })
  }

  // 2. プレート（手前側のバーの端）：その後ろの点
  if (cfg.plateDia > 0 && g.barCenter) {
    const sign = near === 'L' ? 1 : -1
    const plate = g.project([g.barCenter[0], g.barCenter[1], sign * 0.62])
    const rp = cfg.plateDia / 2
    const a = Math.max(0.02, Math.abs(Math.cos(cfg.yawRad))) * ((rp * g.f) / plate.Z)
    const b = (rp * g.f) / plate.Z
    JOINT_NAMES.forEach((jn, k) => {
      const q = P[jn]
      if (q.Z < plate.Z + 0.05) return
      const jr = (0.03 * g.f) / q.Z
      const e = Math.hypot((q.xh - plate.xh) / a, (q.yh - plate.yh) / b) // 1 でふち
      const inside = (1 - e) * Math.min(a, b)
      out[k] = Math.max(out[k], clamp01((inside + jr) / (2 * jr)))
    })
  }

  // 3. ラックの柱（鉛直の棒、幅 5cm）：カメラと体のあいだ
  if (cfg.posts.length > 0) {
    const Zp = g.distM * 0.55
    const half = (0.025 * g.f) / Zp
    JOINT_NAMES.forEach((jn, k) => {
      const q = P[jn]
      if (q.Z < Zp) return
      const jr = (0.03 * g.f) / q.Z
      for (const xp of cfg.posts) out[k] = Math.max(out[k], clamp01((half + jr - Math.abs(q.xh - xp)) / (2 * jr)))
    })
  }

  // 4. ベンチの箱（幅 0.3〜0.4 m、高さ 0.45 m）：手前の側面の後ろにある奥側の点
  if (cfg.bench && g.box) {
    const bw = (near === 'L' ? 1 : -1) * g.box.w
    const corners: Vec[] = [[g.box.u0, 0, bw], [g.box.u1, 0, bw], [g.box.u0, g.box.h, bw], [g.box.u1, g.box.h, bw]]
    const pr = corners.map(c => g.project(c))
    const x0 = Math.min(...pr.map(q => q.xh))
    const x1 = Math.max(...pr.map(q => q.xh))
    const y0 = Math.min(...pr.map(q => q.yh))
    const y1 = Math.max(...pr.map(q => q.yh))
    const Zb = pr.reduce((s, q) => s + q.Z, 0) / pr.length
    JOINT_NAMES.forEach((jn, k) => {
      if (!jn.endsWith(far)) return
      const q = P[jn]
      if (q.Z < Zb + 0.02) return
      const jr = (0.03 * g.f) / q.Z
      const inside = Math.min(q.xh - x0, x1 - q.xh, q.yh - y0, y1 - q.yh)
      out[k] = Math.max(out[k], clamp01((inside + jr) / (2 * jr)))
    })
  }
  return out
}

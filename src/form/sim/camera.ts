/**
 * 試験専用：カメラ（向き φ・左右・鏡像・高さ・距離・傾き・画角・画面比・fps・コマ落ち・手持ちの揺れ）と投影。
 * 数値はすべて【設計値・暫定】（仕様 1.3 節）。
 *
 * 向き：yawDeg＝φ（0＝真横、90＝正面）。手前の側が右なら yaw に 180° を足す（体を半回転させる）。
 * 鏡像（mirrored）は映像の左右反転（内カメラ）で、画面の x と world の x を反転する（左右の名前は人の体のまま）。
 * 傾き（roll）は、世界の上が画面の右へ傾いて見えるとき正（アプリの tilt.ts と同じ向き）。
 */
import { gauss } from './random'
import type { Rng } from './random'
import type { Vec } from './vec'
import { RAD } from './vec'

export interface CameraSpec {
  /** 体を回す角度（度。0＝真横、90＝正面。手前が右なら +180 済み） */
  yawDeg: number
  mirrored: boolean
  heightM: number
  distM: number
  /** カメラの傾き（ロール、度） */
  rollDeg: number
  /** 画面の中心を体の中心に向ける俯仰角に足す、構え方のずれ（度） */
  pitchExtraDeg: number
  vfovDeg: number
  /** 画像の幅÷高さ */
  aspect: number
  fps: number
  /** コマ落ち率 0〜0.2、時刻のゆらぎ（ミリ秒） */
  dropRate: number
  jitterMs: number
  /** 手持ちの揺れの大きさ（度相当。0＝三脚） */
  handheldDeg: number
  /** 傾きセンサーの誤差（度）と、センサーが使えるか */
  tiltErrDeg: number
  tiltAvailable: boolean
}

export interface CamState {
  roll: number
  pitch: number
  dx: number
  dy: number
}

export interface Projected {
  /** カメラ座標（x 右、y 下、z 奥。鏡像のときは x を反転） */
  X: number
  Y: number
  Z: number
  /** 画面中心からの位置（画像の高さ＝1 の単位。x は幅方向だが高さ単位） */
  xh: number
  yh: number
}

export interface CameraRig {
  spec: CameraSpec
  f: number
  /** 体の中心（u, w）と、構図の中心の高さ。セットの間は動かない */
  center: { u: number; w: number; v: number }
  pitchBase: number
  state: CamState[]
  /** フレーム i の傾きセンサーの値（画像の傾き＋誤差）。使えなければ undefined */
  tilt: (i: number) => number | undefined
  /** 画像上の本当の傾き（度、鏡像を含む） */
  trueTilt: (i: number) => number
  project: (p: Vec, i: number) => Projected
}

export function makeCamera(spec: CameraSpec, nFrames: number, center: { u: number; w: number; v: number }, r: Rng): CameraRig {
  const f = 0.5 / Math.tan((spec.vfovDeg * RAD) / 2)
  const yaw = spec.yawDeg * RAD
  const aim = Math.atan2(spec.heightM - center.v, spec.distM)
  const pitchBase = aim + spec.pitchExtraDeg * RAD
  const rollBase = spec.rollDeg * RAD

  // 手持ちの揺れ：時定数 0.8 秒の OU 過程（ロール・ピッチ・位置）
  const state: CamState[] = []
  const rho = Math.exp(-1 / spec.fps / 0.8)
  const amp = spec.handheldDeg * RAD
  const ampPos = spec.handheldDeg * 0.01
  let hr = 0
  let hp = 0
  let hx = 0
  let hy = 0
  const k = Math.sqrt(1 - rho * rho)
  for (let i = 0; i < nFrames; i++) {
    if (amp > 0) {
      hr = rho * hr + k * amp * gauss(r)
      hp = rho * hp + k * amp * gauss(r)
      hx = rho * hx + k * ampPos * gauss(r)
      hy = rho * hy + k * ampPos * gauss(r)
    }
    state.push({ roll: rollBase + hr, pitch: pitchBase + hp, dx: hx, dy: hy })
  }
  const sign = spec.mirrored ? -1 : 1
  const tiltNoise: number[] = state.map(() => 0.2 * gauss(r))
  const trueTilt = (i: number) => sign * state[Math.min(i, state.length - 1)].roll / RAD
  const rig: CameraRig = {
    spec, f, center, pitchBase, state,
    trueTilt,
    tilt: i => (spec.tiltAvailable ? trueTilt(i) + spec.tiltErrDeg + tiltNoise[Math.min(i, tiltNoise.length - 1)] : undefined),
    project: (p, i) => {
      const cs = state[Math.min(i, state.length - 1)]
      const u = p[0] - center.u
      const w = p[2] - center.w
      const x = u * Math.cos(yaw) + w * Math.sin(yaw) - cs.dx
      const z = spec.distM + u * Math.sin(yaw) - w * Math.cos(yaw)
      const y = -(p[1] - spec.heightM) - cs.dy
      const y2 = y * Math.cos(cs.pitch) - z * Math.sin(cs.pitch)
      const z2 = y * Math.sin(cs.pitch) + z * Math.cos(cs.pitch)
      const x3 = x * Math.cos(cs.roll) - y2 * Math.sin(cs.roll)
      const y3 = x * Math.sin(cs.roll) + y2 * Math.cos(cs.roll)
      const Zc = Math.max(z2, 0.05)
      const xs = spec.mirrored ? -x3 : x3
      return { X: xs, Y: y3, Z: Zc, xh: (f * xs) / Zc, yh: (f * y3) / Zc }
    },
  }
  return rig
}

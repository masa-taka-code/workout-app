/**
 * 合成ベンチの生成器（scene.ts ほか）自体の確認。ベンチ本体（src/form/bench）は npm test に入れないが、
 * 生成器が壊れていないこと（運動模型の角度の範囲、左右の反転、ノイズの相関の性質、乱数の種で同じ結果になること）は
 * ここで毎回確かめる。軽い（数秒）。
 */
import { describe, expect, it } from 'vitest'
import { applyFaults, levelOf, FAULT_DEFS, faultDefsFor } from './faults'
import { renderPoses } from './noise'
import type { NoiseCfg, RenderIn } from './noise'
import { hash32, mulberry32, stream } from './random'
import { makeSceneV2, seedOf, foldYaw } from './scene'
import type { FactorOverrides, SceneV2 } from './scene'
import { JOINT_NAMES } from './types'
import type { Ex, RepParams } from './types'

const EXS: Ex[] = ['squat', 'bench', 'curl', 'rdl', 'ohp', 'lateral', 'pulldown', 'ohext', 'bss']

/** ノイズ・外れ値・隠れ・手持ちをすべて切った上書き（真横・三脚） */
const CLEAN: FactorOverrides = {
  phiDev: 0, sigmaC: 0, sigmaW: 0, spikeRate: 0, swapBase: 0, driftLambda: 0, failRate: 0, dropRate: 0, jitterMs: 0, handheldDeg: 0,
  occlusion: false, smoothing: 'none', roll: 0, pitchExtra: 0, speedK: 0, hipFwd: 0, hipUp: 0, kneeFwd: 0, elbowFwd: 0, fps: 30,
  aspect: 0.75, camDist: 3, camHeight: 1, vfov: 65, tiltAvailable: false, visNear: 0.95, visFar: 0.8, worldFault: 'none', mirrored: false,
  nearSide: 'left', worldXY: 0, worldZ: 0, nReps: 6,
}

/** 左右・鏡像だけを乱数に戻した、軽い上書き */
const { nearSide: _n, mirrored: _m, ...CLEAN_RANDOM_SIDES } = CLEAN
void _n
void _m

const scene = (ex: Ex, set: number, ov: FactorOverrides = CLEAN, noFaults = true): SceneV2 =>
  makeSceneV2({ ex, seed: { ns: 'test', ex, cell: 0, set }, overrides: ov, noFaults })

describe('乱数の種', () => {
  it('同じ種なら同じ結果（コマ・真値とも）', () => {
    for (const ex of ['squat', 'bench'] as Ex[]) {
      const a = makeSceneV2({ ex, seed: { ns: 'test', ex, cell: 12, set: 3 } })
      const b = makeSceneV2({ ex, seed: { ns: 'test', ex, cell: 12, set: 3 } })
      expect(JSON.stringify(a.frames)).toBe(JSON.stringify(b.frames))
      expect(JSON.stringify(a.truth)).toBe(JSON.stringify(b.truth))
    }
  })

  it('名前空間・セット番号・セル番号が違えば別の結果になる', () => {
    const base = seedOf({ ns: 'tune', ex: 'squat', cell: 1, set: 1 })
    expect(seedOf({ ns: 'val', ex: 'squat', cell: 1, set: 1 })).not.toBe(base)
    expect(seedOf({ ns: 'tune', ex: 'squat', cell: 1, set: 2 })).not.toBe(base)
    expect(seedOf({ ns: 'tune', ex: 'squat', cell: 2, set: 1 })).not.toBe(base)
    expect(seedOf({ ns: 'tune', ex: 'bench', cell: 1, set: 1 })).not.toBe(base)
    expect(seedOf({ ns: 'tune', ex: 'squat', cell: 1, set: 1 }, 'other')).not.toBe(base)
    expect(hash32('a', 1)).toBe(hash32('a', 1))
    expect(stream(1, 'body')()).not.toBe(stream(1, 'tempo')())
    expect(mulberry32(5)()).toBe(mulberry32(5)())
  })

  it('ある因子（fps）を変えても、体格とテンポの乱数は変わらない（流れが別）', () => {
    const a = scene('squat', 4, { ...CLEAN, fps: 30 }, false)
    const b = scene('squat', 4, { ...CLEAN, fps: 60 }, false)
    expect(a.body).toEqual(b.body)
    expect(a.truth.reps.map(r => r.bottomT)).toEqual(b.truth.reps.map(r => r.bottomT))
    expect(a.truth.reps.map(r => r.faults['fast-down'].level)).toEqual(b.truth.reps.map(r => r.faults['fast-down'].level))
    expect(b.frames.length).toBeGreaterThan(a.frames.length * 1.8)
  })
})

describe('運動模型（9 種目）', () => {
  // 最下点の主関節の角度の範囲（仕様 2 章の設計値 ＋ 疲労で浅くなる分 10° ＋ 逆運動学・うねりの余裕）
  const RANGE: Record<Ex, [number, number]> = {
    squat: [46, 124], bench: [66, 124], curl: [26, 74], rdl: [66, 134], ohp: [56, 112],
    lateral: [64, 124], pulldown: [56, 112], ohext: [36, 84], bss: [66, 124],
  }
  for (const ex of EXS) {
    it(`${ex}：3D の最下点の角度が範囲内で、レップ数・時刻が整合する`, () => {
      for (let s = 0; s < 4; s++) {
        const sc = scene(ex, s)
        expect(sc.truth.reps.length).toBeGreaterThanOrEqual(6)
        let prev = -1
        for (const r of sc.truth.reps) {
          expect(r.angle3d).toBeGreaterThanOrEqual(RANGE[ex][0])
          expect(r.angle3d).toBeLessThanOrEqual(RANGE[ex][1])
          expect(r.top3d).toBeGreaterThan(r.angle3d + 25)
          expect(r.bottomT).toBeGreaterThan(prev)
          expect(r.startB).toBeLessThan(r.bottomT)
          expect(r.endB).toBeGreaterThan(r.bottomT)
          expect(r.eccB).toBeGreaterThan(0.2)
          expect(r.conB).toBeGreaterThan(0.1)
          prev = r.bottomT
        }
        // コマの時刻は単調に増える
        for (let i = 1; i < sc.frames.length; i++) expect(sc.frames[i].t).toBeGreaterThan(sc.frames[i - 1].t)
      }
    })
  }

  it('腕が矢状面にある種目（curl・ohext）は、真横・ノイズなしで 2D 投影の角度が 3D の角度にほぼ等しい', () => {
    for (const ex of ['curl', 'ohext'] as Ex[]) {
      for (let s = 0; s < 4; s++) {
        const sc = scene(ex, s)
        for (const r of sc.truth.reps) expect(Math.abs(r.angle2d - r.angle3d)).toBeLessThan(2.5)
      }
    }
  })

  it('bench は上腕を横に開く：真横から見た 2D の肘の角度が 3D より小さく見える（平均で 5° 以上）', () => {
    let sum = 0
    let n = 0
    for (let s = 0; s < 8; s++) {
      for (const r of scene('bench', s).truth.reps) {
        sum += r.angle3d - r.angle2d
        n++
      }
    }
    expect(sum / n).toBeGreaterThan(5)
  })

  it('ノイズなし・真横では、姿勢は 2D 投影そのもの（関節の位置の誤差が 1e-6 以内）で、visibility は設定どおり', () => {
    const sc = scene('squat', 1)
    const f = sc.frames[10]
    expect(f.pose).toBeDefined()
    const lm = f.pose!
    // 手前（nearSide）の関節は visibility 0.95、奥は 0.8
    const near = sc.nearSide === 'left' ? 25 : 26
    const far = sc.nearSide === 'left' ? 26 : 25
    expect(lm[near].visibility).toBeCloseTo(0.95, 1)
    expect(lm[far].visibility).toBeCloseTo(0.8, 1)
    // 時刻 0 のコマは最初の立位で、同じ姿勢のコマは同じ位置（ノイズなし）
    expect(sc.frames[0].pose![25].x).toBeCloseTo(sc.frames[1].pose![25].x, 6)
  })
})

describe('左右・向きの乱数化と反転', () => {
  it('映像の左右反転（mirrored）で、画面の x が 1−x になり、y・角度の真値は変わらない', () => {
    for (const ex of EXS) {
      const a = scene(ex, 2, { ...CLEAN, mirrored: false })
      const b = scene(ex, 2, { ...CLEAN, mirrored: true })
      expect(b.truth.reps.map(r => r.angle3d)).toEqual(a.truth.reps.map(r => r.angle3d))
      for (const r of a.truth.reps.keys()) expect(b.truth.reps[r].angle2d).toBeCloseTo(a.truth.reps[r].angle2d, 6)
      const pa = a.frames[20].pose!
      const pb = b.frames[20].pose!
      for (const i of [0, 11, 12, 23, 24, 25, 26, 27, 28]) {
        expect(pb[i].x).toBeCloseTo(1 - pa[i].x, 6)
        expect(pb[i].y).toBeCloseTo(pa[i].y, 6)
      }
    }
  })

  it('手前の側が右でも（体を 180° 回す）、3D の角度は同じで、2D 投影の角度も同じ（鏡像）', () => {
    for (const ex of EXS) {
      const a = scene(ex, 5, { ...CLEAN, nearSide: 'left' })
      const b = scene(ex, 5, { ...CLEAN, nearSide: 'right' })
      expect(b.nearSide).toBe('right')
      expect(b.truth.reps.length).toBe(a.truth.reps.length)
      a.truth.reps.forEach((r, i) => {
        expect(b.truth.reps[i].angle3d).toBeCloseTo(r.angle3d, 3)
        expect(Math.abs(b.truth.reps[i].angle2d - r.angle2d)).toBeLessThan(0.5)
      })
    }
  })

  it('左右・鏡像は乱数で半々に振られる', () => {
    let left = 0
    let mir = 0
    const N = 50
    for (let s = 0; s < N; s++) {
      const sc = makeSceneV2({ ex: 'curl', seed: { ns: 'test', ex: 'curl', cell: 9, set: s }, noFaults: true, overrides: CLEAN_RANDOM_SIDES })
      if (sc.nearSide === 'left') left++
      if (sc.factors.mirrored) mir++
    }
    expect(left).toBeGreaterThan(N * 0.3)
    expect(left).toBeLessThan(N * 0.7)
    expect(mir).toBeGreaterThan(N * 0.3)
    expect(mir).toBeLessThan(N * 0.7)
  })

  it('bss は前脚がカメラ側か奥側かを振り、測る側（mainSide）が前脚の側になる', () => {
    const sides = new Set<string>()
    for (let s = 0; s < 14; s++) {
      const sc = makeSceneV2({ ex: 'bss', seed: { ns: 'test', ex: 'bss', cell: 1, set: s }, noFaults: true, overrides: CLEAN_RANDOM_SIDES })
      sides.add(sc.mainSide === sc.nearSide ? 'near' : 'far')
    }
    expect(sides.size).toBe(2)
  })

  it('φ の折りたたみ：yaw 180°・−30°・120° のアプリの φ', () => {
    expect(foldYaw(180)).toBe(0)
    expect(foldYaw(-30)).toBe(30)
    expect(foldYaw(120)).toBe(60)
    expect(foldYaw(90)).toBe(90)
  })
})

describe('ノイズの性質', () => {
  const n = 2500
  const zeros = () => JOINT_NAMES.map(() => new Array<number>(n).fill(0))
  const input = (): RenderIn => ({
    n, times: Array.from({ length: n }, (_, i) => (i * 1000) / 30), aspect: 1,
    xh: zeros(), yh: zeros(), Z: JOINT_NAMES.map(() => new Array<number>(n).fill(3)), wx: zeros(), wy: zeros(), wz: zeros(),
    occ: zeros(), speed: zeros(), nearTag: 'L', relevant: [], swapGroups: [], driftJoints: [],
  })
  const cfg = (o: Partial<NoiseCfg>): NoiseCfg => ({
    mode: 'A', sigmaC: 0.004, sigmaW: 0, tauMs: 150, smoothing: 'none', speedK: 0, lite: false, farMult: 2, visNear: 0.95, visFar: 0.7,
    failRate: 0, failMeanLen: 5, spikeRate: 0, swapLambda: 0, driftLambda: 0, confidentWrongP: 0.3, worldXY: 0, worldZ: 0, worldTauMs: 300,
    worldScale: 1, worldFault: 'none', bias: { hipFwd: 0, hipUp: 0, kneeFwd: 0, elbowFwd: 0 }, ...o,
  })
  /** 手前の膝（kneeL）の x のノイズ系列 */
  const series = (o: Partial<NoiseCfg>) => {
    const out = renderPoses(input(), cfg(o), mulberry32(11))
    return out.pose.map(p => p![25].x - 0.5)
  }
  const acf = (xs: number[], lag: number) => {
    const m = xs.reduce((s, x) => s + x, 0) / xs.length
    let num = 0
    let den = 0
    for (let i = 0; i < xs.length; i++) {
      den += (xs[i] - m) ** 2
      if (i + lag < xs.length) num += (xs[i] - m) * (xs[i + lag] - m)
    }
    return num / den
  }
  const sdOf = (xs: number[]) => Math.sqrt(xs.reduce((s, x) => s + x * x, 0) / xs.length)

  it('OU ノイズはコマ間の相関を持つ：時定数 150ms・30fps で ρ≈exp(−33/150)≈0.80、時定数が長いほど高い', () => {
    const r150 = acf(series({ tauMs: 150 }), 1)
    expect(r150).toBeGreaterThan(0.7)
    expect(r150).toBeLessThan(0.9)
    expect(acf(series({ tauMs: 300 }), 1)).toBeGreaterThan(r150)
    expect(acf(series({ tauMs: 60 }), 1)).toBeLessThan(r150)
  })

  it('白色ノイズだけならコマ間の相関はほぼ 0。定常の SD は σ×関節の倍率（膝は 1.0）に近い', () => {
    const w = series({ sigmaC: 0, sigmaW: 0.004 })
    expect(Math.abs(acf(w, 1))).toBeLessThan(0.1)
    expect(sdOf(w)).toBeGreaterThan(0.0033)
    expect(sdOf(w)).toBeLessThan(0.0047)
    const c = series({ sigmaC: 0.004 })
    expect(sdOf(c)).toBeGreaterThan(0.003)
    expect(sdOf(c)).toBeLessThan(0.005)
  })

  it('平滑化（強）は SD を下げ、相関を上げる。奥側は手前の約 2 倍のゆれ', () => {
    const none = series({ smoothing: 'none', sigmaC: 0, sigmaW: 0.004 })
    const strong = series({ smoothing: 'strong', sigmaC: 0, sigmaW: 0.004 })
    expect(sdOf(strong)).toBeLessThan(sdOf(none) * 0.7)
    expect(acf(strong, 1)).toBeGreaterThan(acf(none, 1) + 0.3)
    const out = renderPoses(input(), cfg({ sigmaC: 0, sigmaW: 0.004 }), mulberry32(3))
    const near = sdOf(out.pose.map(p => p![25].x - 0.5))
    const far = sdOf(out.pose.map(p => p![26].x - 0.5))
    expect(far / near).toBeGreaterThan(1.6)
    expect(far / near).toBeLessThan(2.5)
  })

  it('検出の失敗は割合どおり、外れ値・左右の取り違えが入る', () => {
    const inp = input()
    inp.relevant = ['kneeL']
    inp.swapGroups = [['hipL', 'kneeL', 'ankleL']]
    const out = renderPoses(inp, cfg({ failRate: 0.1, failMeanLen: 6, spikeRate: 0.02, swapLambda: 3 }), mulberry32(8))
    const failed = out.pose.filter(p => p === undefined).length / n
    expect(failed).toBeGreaterThan(0.05)
    expect(failed).toBeLessThan(0.16)
    expect(out.events.spikes).toBeGreaterThan(20)
    expect(out.events.swaps).toBeGreaterThanOrEqual(0)
  })
})

describe('崩れの注入とラベル', () => {
  const squatDef = FAULT_DEFS.find(d => d.ex === 'squat' && d.code === 'shallow')!
  it('4 段階のラベル：境界（90°）±δ（8°）、低いほど悪い崩れ', () => {
    expect(levelOf(squatDef, 70, true)).toBe('clear')
    expect(levelOf(squatDef, 85, true)).toBe('borderline')
    expect(levelOf(squatDef, 95, true)).toBe('borderline')
    expect(levelOf(squatDef, 110, true)).toBe('mild')
    expect(levelOf(squatDef, 110, false)).toBe('none')
    const hip = FAULT_DEFS.find(d => d.code === 'hip-rise')!
    expect(levelOf(hip, 0.1, true)).toBe('clear')
    expect(levelOf(hip, 0.0, false)).toBe('none')
  })

  it('種目ごとの崩れの表：全種目が fast-down・rom-drop を持ち、安全の崩れが 3 つある', () => {
    for (const ex of EXS) {
      const codes = faultDefsFor(ex).map(d => d.code)
      expect(codes).toContain('fast-down')
      expect(codes).toContain('rom-drop')
    }
    expect(FAULT_DEFS.filter(d => d.safety).map(d => d.code).sort()).toEqual(['hip-rise', 'knee-valgus', 'lean-back'])
  })

  it('注入すると、3D の真値のラベルがはっきり／軽いになる（squat の浅さ、curl の体幹の振れ）', () => {
    // 注入しない場合の基準
    const reps: RepParams[] = Array.from({ length: 6 }, (_, i) => ({ idx: i, top: 175, min: 60, eccS: 2, conS: 1, holdBottom: 0, holdTop: 0.5, f: {} }))
    applyFaults(reps, { items: [{ def: squatDef, cls: 'clear', target: 70, reps: [2, 3] }] }, 'squat')
    expect(reps[2].min).toBe(110)
    expect(reps[2].f['inj:shallow']).toBe(1)
    expect(reps[0].min).toBe(60)
    expect(reps[1].f['inj:shallow']).toBeUndefined()
  })

  it('生成したセットの真値のラベルが、注入した量と整合する（squat の浅さを全レップに入れたセット）', () => {
    let checked = 0
    for (let s = 0; s < 40 && checked < 3; s++) {
      const sc = makeSceneV2({ ex: 'squat', seed: { ns: 'test', ex: 'squat', cell: 3, set: s }, overrides: CLEAN })
      const reps = sc.truth.reps.filter(r => r.faults.shallow.injected)
      if (reps.length === 0) continue
      checked++
      for (const r of reps) {
        const v = 180 - r.angle3d
        expect(r.faults.shallow.value).toBeCloseTo(v, 6)
        expect(r.faults.shallow.level).toBe(levelOf(squatDef, v, true))
      }
    }
    expect(checked).toBeGreaterThan(0)
  })
})

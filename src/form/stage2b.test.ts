/**
 * 2回目・後半（bench・pulldown の計測方法、heel-lift・hip-rise の持続量、隠れでの数え）の部品の確認。
 * BAR_COUNT・BAR_TEMPO_ELBOW は既定でオン、他は既定オフ（今の動作）。
 */
import { describe, expect, it } from 'vitest'
import { analyzeSet } from './analysis'
import { RepTracker } from './engine'
import { toAspectCorrected } from './geometry'
import { sustainedMax } from './measure'
import { makeScene } from './synthetic'
import type { SceneSpec } from './synthetic'
import type { FormContext, RepMetrics, RepResult } from './types'
import { ohpPose, repPath } from './testPoses'
import { depthText, countOnlyReps } from '../components/reportFormat'

const ctx = (key: FormContext['key']): FormContext => ({ key, exerciseId: 'ex1', weight: 60, history: [] })
const REPS = Array.from({ length: 5 }, () => ({ minAngle: 80, eccS: 1.0, conS: 0.7 }))

function run(spec: SceneSpec, tuning: Record<string, unknown>): RepResult[] {
  const sc = makeScene(spec)
  const tr = new RepTracker(spec.exercise === 'bench' ? 'bench' : spec.exercise, undefined, { BOTTOM_FIT_MS: 0, ...tuning })
  for (const f of sc.frames) tr.push(f.pose ? toAspectCorrected(f.pose, sc.aspect) : undefined, f.t, f.world)
  return tr.flush()
}

describe('sustainedMax（続いた上昇量）', () => {
  const t = Array.from({ length: 10 }, (_, i) => i * 33.3)
  it('holdMs が 0 以下なら通常の最大値。空なら undefined', () => {
    expect(sustainedMax([1, 5, 2], [0, 33, 66], 0)).toBe(5)
    expect(sustainedMax([], [], 100)).toBeUndefined()
  })
  it('1 コマだけの飛び出しは拾わず、続いた量だけを返す', () => {
    const s = [0, 0, 9, 0, 0, 2, 2, 2, 2, 2]
    expect(sustainedMax(s, t, 100)).toBe(2)
    expect(sustainedMax(s, t, 0)).toBe(9)
  })
  it('コマが足りない（窓が系列より長い）ときは undefined', () => {
    expect(sustainedMax([1, 2, 3], [0, 33, 66], 500)).toBeUndefined()
  })
})

describe('バーの高さで数える（BAR_COUNT）', () => {
  const spec: SceneSpec = { exercise: 'bench', reps: REPS, camera: { yawDeg: 0 }, seed: 11 }
  it('既定（オン）では barCounted・barTravel が付き、回数は変わらない。BAR_COUNT: false なら肘の角度で数える', () => {
    const off = run(spec, { BAR_COUNT: false })
    const on = run(spec, { STABILITY_FOREARM: true })
    expect(on.length).toBe(off.length)
    expect(on.length).toBe(5)
    expect(on.every(r => r.metrics?.barCounted === true)).toBe(true)
    expect(on.every(r => (r.metrics?.barTravel ?? 0) > 0.1)).toBe(true)
    expect(off.some(r => r.metrics?.barCounted)).toBe(false)
  })
  it('既定（バーの高さで数える）でも bench の barPathDrift・hipRise・velocityLossPct・concentricVelocity が出る', () => {
    const reps = run(spec, {})
    expect(reps.length).toBe(5)
    expect(reps.every(r => r.metrics?.barCounted === true)).toBe(true)
    const ms: RepMetrics[] = reps.map(r => (r.metrics ?? {}) as RepMetrics)
    for (const k of ['barPathDrift', 'velocityLossPct', 'concentricVelocity'] as const) {
      expect(ms.some(x => x[k] !== undefined), k).toBe(true)
    }
    expect(ms.some(x => x.hipRise !== undefined), 'hipRise').toBe(true)
    // timeInStretch は肘の角度が前提の指標なので、バーの高さで数えるときは出さない（measure.ts の仕様）
    expect(ms.every(x => x.timeInStretch === undefined)).toBe(true)
  })
  it('既定（バーの高さで数える）でも pulldown の velocityLossPct が出る（2 レップ目が遅ければ 0 より大きい）', () => {
    const frames = [
      ...repPath({ top: 170, bottoms: [60], downSec: 1, upSec: 1, startMs: 1000 }),
      ...repPath({ top: 170, bottoms: [60], downSec: 2, upSec: 1, startMs: 5000 }),
    ]
    const tr = new RepTracker('pulldown', undefined, { BOTTOM_FIT_MS: 0 })
    for (const f of frames) tr.push(ohpPose(f.angle), f.t)
    const reps = tr.flush()
    expect(reps).toHaveLength(2)
    expect(reps[0].metrics?.barCounted).toBe(true)
    expect(reps[0].metrics?.velocityLossPct).toBe(0)
    expect(reps[1].metrics?.velocityLossPct as number).toBeGreaterThan(20)
  })
  it('バーの高さで数えた bench は、基準が無ければ「浅い」を出さず、注記を出す', () => {
    const on = run(spec, { BAR_COUNT: true })
    const rep = analyzeSet(on, ctx('bench'))
    expect(rep.faults.map(f => f.code)).not.toContain('shallow')
    expect(rep.notes?.some(n => n.includes('バーの高さで数えました'))).toBe(true)
  })
})

describe('回数のみ（countOnly）', () => {
  const co: RepResult = { index: 2, score: 0, romDeg: 0, eccentricSec: 0, concentricSec: 0, minAngle: 0, maxAngle: 0, issues: [], countOnly: true }
  it('表では角度を「—」にし、番号を拾える', () => {
    expect(depthText(co)).toBe('—')
    expect(countOnlyReps([co])).toEqual([2])
  })
  it('採点・崩れの対象から外れ、注記が付く', () => {
    const ok: RepResult = { ...co, index: 1, score: 90, romDeg: 90, minAngle: 80, maxAngle: 170, countOnly: undefined }
    const rep = analyzeSet([ok, co], ctx('rdl'))
    expect(rep.notes?.some(n => n.includes('回数のみ（関節が隠れていた）：2回目'))).toBe(true)
    expect(rep.overallScore).toBe(90)
  })
})

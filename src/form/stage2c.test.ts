/**
 * 2回目・stage 2c：バーの高さで数えるレップのテンポを、肘の 2D 角度の系列から出し直す（BAR_TEMPO_ELBOW）の確認。
 * 既定はオフ（今の動作）。ここでは、オンにしたときの動きと、肘が見えないときにオフと同じになることを確かめる。
 */
import { describe, expect, it } from 'vitest'
import { RepTracker } from './engine'
import { toAspectCorrected } from './geometry'
import { makeScene } from './synthetic'
import type { SceneSpec } from './synthetic'
import type { RepResult } from './types'
import { DEFAULT_TUNING } from './tuning'

const REPS = Array.from({ length: 5 }, () => ({ minAngle: 80, eccS: 2.0, conS: 1.0 }))
const spec: SceneSpec = { exercise: 'bench', reps: REPS, camera: { yawDeg: 0 }, seed: 21 }

function run(tuning: Record<string, unknown>, hideElbow = false): { reps: RepResult[]; truth: ReturnType<typeof makeScene>['truth'] } {
  const sc = makeScene(spec)
  const tr = new RepTracker('bench', undefined, { BOTTOM_FIT_MS: 0, BAR_COUNT: true, STABILITY_FOREARM: true, ...tuning })
  for (const f of sc.frames) {
    let pose = f.pose ? toAspectCorrected(f.pose, sc.aspect) : undefined
    if (pose && hideElbow) pose = pose.map((p, i) => (i === 13 || i === 14 ? { ...p, visibility: 0 } : p))
    tr.push(pose, f.t, f.world)
  }
  return { reps: tr.flush(), truth: sc.truth }
}

describe('BAR_TEMPO_ELBOW', () => {
  it('既定はオン', () => {
    expect(DEFAULT_TUNING.BAR_TEMPO_ELBOW).toBe(true)
  })
  it('オンでも回数・最下点の時刻は変わらず、テンポは肘の系列の定義（真値）に近づく（または同等）', () => {
    const off = run({ BAR_TEMPO_ELBOW: false })
    const on = run({})
    expect(on.reps.length).toBe(off.reps.length)
    expect(on.reps.length).toBe(5)
    expect(on.reps.map(r => r.bottomT)).toEqual(off.reps.map(r => r.bottomT))
    const err = (rs: RepResult[]) => rs.reduce((s, r, i) => s + Math.abs(r.eccentricSec - off.truth[i].eccS) + Math.abs(r.concentricSec - off.truth[i].conS), 0)
    expect(err(on.reps)).toBeLessThanOrEqual(err(off.reps) + 1e-9)
  })
  it('肘が見えないコマばかりのときは、オフと同じ値になる', () => {
    const off = run({ BAR_TEMPO_ELBOW: false }, true)
    const on = run({}, true)
    expect(on.reps).toEqual(off.reps)
  })
})

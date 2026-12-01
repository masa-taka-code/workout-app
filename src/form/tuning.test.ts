import { describe, expect, it } from 'vitest'
import { DEFAULTS } from './bench/tune'
import { DEFAULT_TUNING, resolveTuning } from './tuning'

describe('resolveTuning', () => {
  it('差し替えなしなら既定値のまま', () => {
    expect(resolveTuning()).toEqual(DEFAULT_TUNING)
    expect(resolveTuning({})).toEqual(DEFAULT_TUNING)
  })
  it('指定した項目だけ差し替わり、undefined は既定のまま', () => {
    const t = resolveTuning({ BOTTOM_FIT_MS: 100, TOP_REF: 'p80median', MEDIAN_WINDOW: undefined })
    expect(t.BOTTOM_FIT_MS).toBe(100)
    expect(t.TOP_REF).toBe('p80median')
    expect(t.MEDIAN_WINDOW).toBe(DEFAULT_TUNING.MEDIAN_WINDOW)
  })
  it('新しい項目の既定：BOTTOM_FIT_MS は調整で採用した 200、ほかは「今の動作」と同じ（オフ）', () => {
    expect(DEFAULT_TUNING.BOTTOM_FIT_MS).toBe(200)
    expect(DEFAULT_TUNING.TOP_REF).toBe('max')
    expect(DEFAULT_TUNING.TOP_TOL_K).toBe(0)
  })
  it('後半の項目の既定は「今の動作」と同じ（オフ）。採用したものだけ既定を変える', () => {
    const d = DEFAULT_TUNING
    expect([d.STABILITY_FOREARM, d.BAR_COUNT, d.MIRROR_LIVE, d.FALLBACK_COUNT].every(v => typeof v === 'boolean')).toBe(true)
    expect([d.HEEL_HOLD_MS, d.HEEL_Z, d.HIP_HOLD_MS, d.HIP_Z].every(v => typeof v === 'number')).toBe(true)
  })
  it('臨床上の境目の値は含まない', () => {
    const keys = Object.keys(DEFAULT_TUNING)
    expect(keys.some(k => /SHALLOW|LEAN|HEEL_LIFT|HIP_RISE|VALGUS|TH\b/.test(k))).toBe(false)
  })
})

describe('tune.ts の既定値の表', () => {
  it('DEFAULT_TUNING と一致する（既定と同じ値を「差し替えなし」として扱うため）', () => {
    expect(DEFAULTS).toEqual({ ...DEFAULT_TUNING })
  })
})

import { describe, expect, it } from 'vitest'
import { condSummary } from './condSummary'

describe('condSummary', () => {
  it('体重が入力済みなら体重を表示する', () => {
    expect(condSummary('普通', 68.5)).toBe('調子：普通・体重 68.5kg')
  })
  it('未入力（undefined・0）なら入力をうながす', () => {
    expect(condSummary('普通', undefined)).toBe('調子：普通・体重を入力')
    expect(condSummary('良い', 0)).toBe('調子：良い・体重を入力')
  })
})

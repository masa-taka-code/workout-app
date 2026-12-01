import { describe, expect, it } from 'vitest'
import { fitBottom, movingMedian, noiseSd, p80median, reboundBounds } from './bottom'
import type { TimedAngle } from './bottom'
import { RepTracker } from './engine'
import { mulberry32 } from './synthetic'
import { curlPose } from './testPoses'

/** 余弦の谷：top から min まで T 秒で下り、同じ T 秒で戻る。谷の時刻は t0 + T */
function cosineValley(top: number, min: number, T: number, fps: number, t0 = 0): TimedAngle[] {
  const out: TimedAngle[] = []
  for (let t = 0; t <= 2 * T + 1e-9; t += 1 / fps) {
    out.push({ t: t0 + t * 1000, a: top - ((top - min) * (1 - Math.cos((Math.PI * t) / T))) / 2 })
  }
  return out
}

describe('fitBottom（最下点の決め直し）', () => {
  it('ノイズなしの余弦の谷なら、真の最下点の値と時刻を ±0.1° ・±1 コマ未満で戻す', () => {
    const s = cosineValley(170, 60, 1.5, 30)
    // 谷が標本の間に落ちるようにずらす（真の谷は t = 1500ms、標本は 33.3ms 間隔なので 1500 は標本の上。少しずらす）
    const shifted = s.map(p => ({ t: p.t + 10, a: p.a }))
    let imin = 0
    shifted.forEach((p, i) => { if (p.a < shifted[imin].a) imin = i })
    const fit = fitBottom(shifted, shifted[imin].t, 100)
    expect(fit).toBeDefined()
    expect(fit!.angle).toBeGreaterThan(59.9)
    expect(fit!.angle).toBeLessThan(60.1)
    expect(Math.abs(fit!.t - 1510)).toBeLessThan(5)
  })

  it('ノイズがあると生の最小は真の谷より深く出るが、当てはめた値は真の谷に近い（平均して）', () => {
    const rnd = mulberry32(7)
    const gauss = () => Math.sqrt(-2 * Math.log(Math.max(rnd(), 1e-12))) * Math.cos(2 * Math.PI * rnd())
    let rawErr = 0
    let fitErr = 0
    const N = 60
    for (let k = 0; k < N; k++) {
      const s = cosineValley(150, 90, 1.0, 30).map(p => ({ t: p.t, a: p.a + 2.5 * gauss() }))
      let imin = 0
      s.forEach((p, i) => { if (p.a < s[imin].a) imin = i })
      const fit = fitBottom(s, s[imin].t, 150)!
      rawErr += s[imin].a - 90
      fitErr += fit.angle - 90
    }
    expect(rawErr / N).toBeLessThan(-1.5)
    expect(Math.abs(fitErr / N)).toBeLessThan(Math.abs(rawErr / N) / 2)
  })

  it('底が平ら（止め）のときは、谷の値 + 1° 以内の区間の中央を最下点の時刻にする', () => {
    const s: TimedAngle[] = []
    for (let i = 0; i < 90; i++) {
      const t = i * (1000 / 30)
      // 0〜1000ms で下り、1000〜1600ms は 80° で止まり、1600〜2600ms で戻る
      const a = t < 1000 ? 170 - (90 * t) / 1000 : t < 1600 ? 80 : 80 + (90 * (t - 1600)) / 1000
      s.push({ t, a })
    }
    const fit = fitBottom(s, 1600 - 33, 100)!
    expect(Math.abs(fit.t - 1300)).toBeLessThan(40)
  })

  it('コマが足りない・窓 0 のときは undefined（今のまま）', () => {
    expect(fitBottom([{ t: 0, a: 100 }, { t: 33, a: 90 }], 33, 100)).toBeUndefined()
    expect(fitBottom(cosineValley(170, 60, 1, 30), 1000, 0)).toBeUndefined()
  })
})

describe('部品', () => {
  it('p80median は上位 20% の中央値（最低 1 つ）', () => {
    expect(p80median([])).toBeUndefined()
    expect(p80median([170])).toBe(170)
    expect(p80median([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])).toBe(9.5)
  })
  it('noiseSd は 6 コマ未満なら undefined。ゆっくりした変化では 0 に近く、ノイズでは SD に近い', () => {
    expect(noiseSd([1, 2, 3])).toBeUndefined()
    const ramp = Array.from({ length: 30 }, (_, i) => i * 0.1)
    expect(noiseSd(ramp)).toBeLessThan(0.01)
    const rnd = mulberry32(3)
    const g = () => Math.sqrt(-2 * Math.log(Math.max(rnd(), 1e-12))) * Math.cos(2 * Math.PI * rnd())
    const noisy = Array.from({ length: 400 }, () => 170 + 1.5 * g())
    expect(noiseSd(noisy)!).toBeGreaterThan(1.2)
    expect(noiseSd(noisy)!).toBeLessThan(1.8)
  })
  it('movingMedian は端を使える範囲で見る', () => {
    expect(movingMedian([1, 9, 2, 8, 3], 3)).toEqual([5, 2, 8, 3, 5.5])
  })
  it('reboundBounds は最下点から前後に向かって、伸びきり − tol に達した最初のコマを開始・終了にする', () => {
    const s = cosineValley(170, 60, 1.0, 30, 500)
    const b = reboundBounds(s, 500 + 1000, 170, 3)
    expect(b.startT).toBeDefined()
    expect(b.endT).toBeDefined()
    expect(b.startT!).toBeLessThan(700)
    expect(b.endT!).toBeGreaterThan(2300)
  })
})

describe('RepTracker：最下点の決め直し（BOTTOM_FIT_MS）', () => {
  /** 余弦の動きの 3 レップ（下ろす 1.5 秒・上げる 1.5 秒、30fps）に、一定の乱数のノイズを足す */
  const makeFrames = () => {
    const rnd = mulberry32(11)
    const out: { t: number; a: number }[] = []
    let t = 1000
    const dt = 1000 / 30
    for (let i = 0; i < 15; i++, t += dt) out.push({ t, a: 170 })
    for (let rep = 0; rep < 3; rep++) {
      for (let k = 0; k < 90; k++, t += dt) out.push({ t, a: 170 - (110 * (1 - Math.cos((Math.PI * k) / 45))) / 2 })
      for (let i = 0; i < 15; i++, t += dt) out.push({ t, a: 170 })
    }
    return out.map(f => ({ t: f.t, a: f.a + (rnd() - 0.5) * 5 }))
  }
  const run = (tracker: RepTracker) => {
    for (const f of makeFrames()) tracker.push(curlPose(f.a), f.t)
    return tracker.flush()
  }
  it('既定は 200（調整で採用）。明示した 200 と同じ値で、0 を指定すると決め直さない（改修前の動作）', () => {
    const a = run(new RepTracker('curl'))
    const b = run(new RepTracker('curl', undefined, { BOTTOM_FIT_MS: 200 }))
    expect(b).toEqual(a)
    expect(a.length).toBe(3)
    const off = run(new RepTracker('curl', undefined, { BOTTOM_FIT_MS: 0 }))
    expect(off.length).toBe(3)
  })
  it('有効にすると、最下点の値は真の谷（60°）の近く（1° 以内）で、回数は変わらない', () => {
    const a = run(new RepTracker('curl', undefined, { BOTTOM_FIT_MS: 0 }))
    const b = run(new RepTracker('curl', undefined, { BOTTOM_FIT_MS: 150 }))
    expect(b.length).toBe(a.length)
    const err = (rs: typeof a) => rs.reduce((s, r) => s + Math.abs(r.minAngle - 60), 0) / rs.length
    expect(err(b)).toBeLessThan(1)
    expect(err(a)).toBeLessThan(1)
  })
  it('TOP_REF・TOP_TOL_K を変えても回数は変わらず、時間は正の値', () => {
    const t = run(new RepTracker('curl', undefined, { TOP_REF: 'p80median', TOP_TOL_K: 2 }))
    expect(t.length).toBe(3)
    for (const r of t) {
      expect(r.eccentricSec).toBeGreaterThan(0)
      expect(r.concentricSec).toBeGreaterThan(0)
    }
  })
})

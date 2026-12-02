import { describe, expect, it } from 'vitest'
import type { Exercise } from '../types'
import { FrameGate, frameTimeMs } from './frames'
import { RepTracker, baselineFrom, formKeyFor, setupGuide, summarizeSet } from './engine'
import { jointAngle, tiltFromVertical } from './geometry'
import {
  benchPose, combineSides, curlPose, repPath, setJointVisibility, setVisibility, squatPose,
} from './testPoses'
import type { PathFrame } from './testPoses'
import type { FormExerciseKey, FrameResult, Pose, RepResult } from './types'

/** 動きの全フレームを流し込み、最後の結果を返す */
function run(
  tracker: RepTracker,
  frames: PathFrame[],
  make: (f: PathFrame) => Pose,
): { last: FrameResult; all: FrameResult[] } {
  const all = frames.map((f) => tracker.push(make(f), f.t))
  return { last: all[all.length - 1], all }
}

const issueCodes = (r: RepResult) => r.issues.map((i) => i.code)

const squatPath = (bottoms: number[], downSec = 1.5, upSec = 1) =>
  repPath({ top: 170, bottoms, downSec, upSec })

describe('geometry', () => {
  it('jointAngle は頂点の角度を返す', () => {
    expect(jointAngle({ x: 1, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 1 })).toBeCloseTo(90, 5)
    expect(jointAngle({ x: -1, y: 0 }, { x: 0, y: 0 }, { x: 1, y: 0 })).toBeCloseTo(180, 5)
    expect(jointAngle({ x: 1, y: 0 }, { x: 0, y: 0 }, { x: 1, y: 1 })).toBeCloseTo(45, 5)
  })
  it('tiltFromVertical は鉛直からの角度を返す（y は下向きが正）', () => {
    expect(tiltFromVertical({ x: 0, y: 1 }, { x: 0, y: 0 })).toBeCloseTo(0, 5)
    expect(tiltFromVertical({ x: 0, y: 1 }, { x: 1, y: 0 })).toBeCloseTo(45, 5)
    expect(tiltFromVertical({ x: 0, y: 0 }, { x: 1, y: 0 })).toBeCloseTo(90, 5)
  })
  it('生成した姿勢から入力どおりの角度が出る', () => {
    const t = new RepTracker('squat')
    const f = t.push(squatPose(100, 30), 0)
    expect(f.visible).toBe(true)
    expect(f.angles.knee).toBeCloseTo(100, 3)
    expect(f.angles.torso).toBeCloseTo(30, 3)
    const c = new RepTracker('curl').push(curlPose(80, 20, 10), 0)
    expect(c.angles.elbow).toBeCloseTo(80, 3)
    expect(c.angles.upperArm).toBeCloseTo(20, 3)
    expect(c.angles.torso).toBeCloseTo(10, 3)
    const b = new RepTracker('bench', undefined, { BAR_COUNT: false }).push(benchPose(120), 0)
    expect(b.angles.elbow).toBeCloseTo(120, 3)
  })
  it('角度は直近3フレームの中央値で外れ値だけを除く（2フレームのときは平均）', () => {
    const t = new RepTracker('squat')
    t.push(squatPose(170, 0), 0)
    const f = t.push(squatPose(100, 0), 33)
    expect(f.angles.knee).toBeCloseTo(135, 3)
    // 1フレームだけ飛んだ値（外れ値）は出てこない
    t.reset()
    t.push(squatPose(100, 0), 0)
    t.push(squatPose(100, 0), 33)
    expect(t.push(squatPose(170, 0), 66).angles.knee).toBeCloseTo(100, 3)
    // 続けて変われば追従する
    expect(t.push(squatPose(170, 0), 99).angles.knee).toBeCloseTo(170, 3)
  })
})

describe('左右の選択と visibility', () => {
  it('visibility の平均が高い側を使い、差が 0.1 未満なら前回の側を維持する', () => {
    const left = squatPose(170, 0)
    const right = squatPose(100, 0)
    const t = new RepTracker('squat')
    let f = t.push(setVisibility(setVisibility(combineSides(left, right), 'left', 0.9), 'right', 0.6), 0)
    expect(f.angles.knee).toBeCloseTo(170, 3)
    // 右がわずかに高い（差 0.05）→ 左のまま
    f = t.push(setVisibility(setVisibility(combineSides(left, right), 'left', 0.8), 'right', 0.85), 33)
    expect(f.angles.knee).toBeCloseTo(170, 3)
    // 右が 0.15 高い → 右へ切り替わる。別の関節の値なので中央値の窓は捨て、右の値（100）がそのまま出る
    // （平滑化が指数移動平均だった頃は 135 だった。変更前後の値と理由は報告参照）
    f = t.push(setVisibility(setVisibility(combineSides(left, right), 'left', 0.8), 'right', 0.95), 66)
    expect(f.angles.knee).toBeCloseTo(100, 3)
  })
  it('最初のフレームは visibility が高い右側を選べる', () => {
    const t = new RepTracker('squat')
    const f = t.push(setVisibility(setVisibility(combineSides(squatPose(170, 0), squatPose(100, 0)), 'left', 0.6), 'right', 0.9), 0)
    expect(f.angles.knee).toBeCloseTo(100, 3)
  })
  it('必要な関節の visibility が 0.5 未満なら visible: false で状態を変えない', () => {
    const t = new RepTracker('squat')
    const frames = squatPath([70])
    const mid = Math.floor(frames.length / 2)
    let invisibleCount = 0
    const all = frames.map((f, i) => {
      let pose = squatPose(f.angle, 15)
      if (i >= mid - 3 && i < mid) {
        pose = setJointVisibility(pose, 'knee', 0.4)
        invisibleCount++
      }
      return t.push(pose, f.t)
    })
    const hidden = all.slice(mid - 3, mid)
    expect(invisibleCount).toBe(3)
    expect(hidden.every((r) => !r.visible && Object.keys(r.angles).length === 0)).toBe(true)
    expect(all[all.length - 1].reps).toHaveLength(1)
  })
  it('pose が undefined のフレームは無視される', () => {
    const t = new RepTracker('squat')
    const f = t.push(undefined, 0)
    expect(f.visible).toBe(false)
    expect(f.phase).toBe('idle')
    expect(f.reps).toEqual([])
  })
  it('見えない側の関節は無視される（片側だけ見えていれば採点できる）', () => {
    const t = new RepTracker('squat')
    const pose = setVisibility(squatPose(100, 0), 'right', 0.1)
    expect(t.push(pose, 0).visible).toBe(true)
  })
})

describe('スクワット', () => {
  it('深いスクワットは1レップで満点、時間と可動域が測れる', () => {
    const t = new RepTracker('squat')
    const { last } = run(t, squatPath([70]), (f) => squatPose(f.angle, 20))
    expect(last.reps).toHaveLength(1)
    const r = last.reps[0]
    expect(r.index).toBe(1)
    expect(r.issues).toEqual([])
    expect(r.score).toBe(100)
    expect(Math.abs(r.minAngle - 70)).toBeLessThan(1)
    expect(Math.abs(r.maxAngle - 170)).toBeLessThan(1)
    expect(Math.abs(r.romDeg - 100)).toBeLessThan(2)
    expect(r.romPct).toBeUndefined()
    // 下ろす 1.5 秒（開始判定の遅れで ±0.3 秒）、上げる 1 秒
    expect(Math.abs(r.eccentricSec - 1.5)).toBeLessThan(0.4)
    expect(Math.abs(r.concentricSec - 1)).toBeLessThan(0.4)
    expect(last.phase).toBe('top')
  })
  it('浅いスクワットは shallow で 30 点減点', () => {
    const t = new RepTracker('squat')
    const { last } = run(t, squatPath([120]), (f) => squatPose(f.angle, 20))
    expect(last.reps).toHaveLength(1)
    expect(issueCodes(last.reps[0])).toEqual(['shallow'])
    expect(last.reps[0].score).toBe(70)
    expect(last.reps[0].issues[0].message).toBe('しゃがみが浅い')
  })
  it('前傾しすぎは lean で 15 点減点、動作中に cue「胸を起こして」が出る', () => {
    const t = new RepTracker('squat')
    const { last, all } = run(t, squatPath([70]), (f) => squatPose(f.angle, 65))
    expect(issueCodes(last.reps[0])).toEqual(['lean'])
    expect(last.reps[0].score).toBe(85)
    expect(all.some((r) => r.cue === '胸を起こして')).toBe(true)
  })
  it('前傾が 55° 以下なら lean にならない', () => {
    const t = new RepTracker('squat')
    const { last, all } = run(t, squatPath([70]), (f) => squatPose(f.angle, 50))
    expect(last.reps[0].issues).toEqual([])
    expect(all.every((r) => r.cue !== '胸を起こして')).toBe(true)
  })
  it('完了から2秒間だけ、最も減点の大きい issue の message が cue に出る', () => {
    const t = new RepTracker('squat')
    // 浅い（30）と前傾（15）の両方 → cue は「しゃがみが浅い」
    const frames = repPath({ top: 170, bottoms: [120], downSec: 1.5, upSec: 1, holdTopSec: 2.5 })
    const { all } = run(t, frames, (f) => squatPose(f.angle, 65))
    const doneAt = all.findIndex((r) => r.reps.length === 1)
    expect(all[doneAt].cue).toBe('しゃがみが浅い')
    // 完了の 1 秒後（30 フレーム後）はまだ出ている
    expect(all[doneAt + 30].cue).toBe('しゃがみが浅い')
    // 完了の 2 秒より後には消える
    const last = frames[frames.length - 1]
    expect(last.t - frames[doneAt].t).toBeGreaterThan(2000)
    expect(all[all.length - 1].cue).toBeUndefined()
  })
  it('下ろす動作が1秒未満なら fast-down で 10 点減点', () => {
    const t = new RepTracker('squat')
    const { last } = run(t, squatPath([70], 0.5, 1), (f) => squatPose(f.angle, 20))
    expect(issueCodes(last.reps[0])).toEqual(['fast-down'])
    expect(last.reps[0].score).toBe(90)
    expect(last.reps[0].eccentricSec).toBeLessThan(1)
  })
  it('小さな動きはレップにならない', () => {
    const t = new RepTracker('squat')
    // 170 → 140 → 170（最小角度が top − 30 = 130 より大きい）
    const { last } = run(t, squatPath([140]), (f) => squatPose(f.angle, 20))
    expect(last.reps).toHaveLength(0)
  })
  it('曲げ始めから8秒以上戻らなければレップにならない', () => {
    const slow = new RepTracker('squat')
    const r = run(slow, squatPath([70], 1.5, 9), (f) => squatPose(f.angle, 20))
    expect(r.last.reps).toHaveLength(0)
  })
  it('2.5秒下ろし＋1.5秒上げ（計4秒）のレップは数えられる', () => {
    const t = new RepTracker('squat')
    const { last } = run(t, squatPath([70], 2.5, 1.5), (f) => squatPose(f.angle, 20))
    expect(last.reps).toHaveLength(1)
    expect(last.reps[0].issues).toEqual([])
  })
  it('3レップ目で可動域が最初の85%未満になると rom-drop', () => {
    const t = new RepTracker('squat')
    const { last } = run(t, squatPath([70, 70, 90]), (f) => squatPose(f.angle, 20))
    expect(last.reps).toHaveLength(3)
    expect(issueCodes(last.reps[0])).toEqual([])
    expect(issueCodes(last.reps[1])).toEqual([])
    expect(issueCodes(last.reps[2])).toEqual(['rom-drop'])
    expect(last.reps[2].score).toBe(90)
    expect(last.reps.map((r) => r.index)).toEqual([1, 2, 3])
  })
})

describe('答え合わせ用の記録（最下点の時刻・側）', () => {
  it('レップに最下点の時刻（秒）と開始の時刻を載せる。最下点は最小角度のコマ付近', () => {
    const t = new RepTracker('squat')
    const path = squatPath([70])
    const { last, all } = run(t, path, (f) => squatPose(f.angle, 20))
    const r = last.reps[0]
    const minFrame = path.reduce((m, f) => (f.angle < m.angle ? f : m), path[0])
    expect(r.bottomT).toBeDefined()
    expect(Math.abs((r.bottomT as number) - minFrame.t / 1000)).toBeLessThan(0.3)
    expect(r.startT as number).toBeLessThan(r.bottomT as number)
    // 見えているコマは、使った側を返す
    expect(all[all.length - 1].side === 'left' || all[all.length - 1].side === 'right').toBe(true)
  })
})

describe('基準（baseline）', () => {
  it('基準より可動域が狭いと short-rom と romPct が付く', () => {
    const base = { romDeg: 100, minAngle: 70, maxAngle: 170 }
    const t = new RepTracker('squat', base, { BOTTOM_FIT_MS: 0 })
    const { last } = run(t, squatPath([90]), (f) => squatPose(f.angle, 20))
    const r = last.reps[0]
    expect(r.romPct).toBeCloseTo(0.8, 2)
    expect(issueCodes(r)).toEqual(['short-rom'])
    expect(r.issues[0].message).toBe('いつもより可動域が20%狭い')
    expect(r.issues[0].fix).toBe('基準動画と同じ深さ・伸びまで動かしましょう')
    expect(r.score).toBe(80)
  })
  it('基準と同じ可動域なら short-rom にならない', () => {
    const t = new RepTracker('squat', { romDeg: 100, minAngle: 70, maxAngle: 170 })
    const { last } = run(t, squatPath([70]), (f) => squatPose(f.angle, 20))
    expect(last.reps[0].romPct).toBeGreaterThanOrEqual(0.98)
    expect(last.reps[0].issues).toEqual([])
  })
  it('baselineFrom はレップから基準を作る', () => {
    const t = new RepTracker('squat')
    const { last } = run(t, squatPath([70]), (f) => squatPose(f.angle, 20))
    const r = last.reps[0]
    // スクワットは体幹の前傾（計測値）も基準に含める
    expect(baselineFrom(r)).toEqual({ romDeg: r.romDeg, minAngle: r.minAngle, maxAngle: r.maxAngle, trunkLeanMax: r.metrics?.trunkLeanMax })
    expect(r.metrics?.trunkLeanMax).toBeTypeOf('number')
  })
  it('reset でレップと状態が消える', () => {
    const t = new RepTracker('squat')
    run(t, squatPath([70]), (f) => squatPose(f.angle, 20))
    t.reset()
    const f = t.push(squatPose(170, 0), 0)
    expect(f.reps).toEqual([])
    expect(f.phase).toBe('top')
  })
})

describe('ベンチプレス', () => {
  // 肘の角度で数える従来の方式（BAR_COUNT: false）の確認。benchPose は手首が肩より下で、バーの高さでは数えられない
  const path = (bottom: number) => repPath({ top: 170, bottoms: [bottom], downSec: 1.5, upSec: 1 })
  it('胸まで下ろせば減点なし', () => {
    const t = new RepTracker('bench', undefined, { BAR_COUNT: false })
    const { last } = run(t, path(60), (f) => benchPose(f.angle))
    expect(last.reps).toHaveLength(1)
    expect(last.reps[0].issues).toEqual([])
  })
  it('最小角度が 100° より大きいと shallow で 25 点減点', () => {
    const t = new RepTracker('bench', undefined, { BAR_COUNT: false })
    const { last } = run(t, path(110), (f) => benchPose(f.angle))
    expect(issueCodes(last.reps[0])).toEqual(['shallow'])
    expect(last.reps[0].issues[0].message).toBe('バーを胸まで下ろせていない')
    expect(last.reps[0].score).toBe(75)
  })
})

describe('カール', () => {
  const path = (bottom: number, down = 1.2, up = 2.5) =>
    repPath({ top: 165, bottoms: [bottom], downSec: down, upSec: up })
  it('下ろす動作は後半。きれいなレップは減点なし', () => {
    const t = new RepTracker('curl')
    const { last } = run(t, path(40), (f) => curlPose(f.angle, 5, 3))
    expect(last.reps).toHaveLength(1)
    expect(last.reps[0].issues).toEqual([])
    // 巻き上げ 1.2 秒（concentric＝前半）。下ろし 2.5 秒（eccentric＝後半）は、130° より上の分を角度の比率で推定して約 2.5 秒
    expect(last.reps[0].eccentricSec).toBeGreaterThan(2.2)
    expect(last.reps[0].eccentricSec).toBeLessThan(2.9)
    expect(Math.abs(last.reps[0].concentricSec - 1.2)).toBeLessThan(0.4)
  })
  it('巻き上げが速くても fast-down にならず、下ろしが速いと fast-down になる', () => {
    const quickUp = new RepTracker('curl')
    expect(run(quickUp, path(40, 0.5), (f) => curlPose(f.angle, 5, 3)).last.reps[0].issues).toEqual([])
    const quickDown = new RepTracker('curl')
    const r = run(quickDown, path(40, 1.2, 0.5), (f) => curlPose(f.angle, 5, 3)).last.reps[0]
    expect(issueCodes(r)).toEqual(['fast-down'])
  })
  it('130° より上の伸ばしきりまでの下ろし時間も角度の比率で推定し、1.5 秒の下ろしは fast-down にしない', () => {
    // 165° → 80° を 1.0 秒で巻き上げ、80° → 165° を 1.5 秒で下ろす。130° 到達までは約 0.9 秒しか測れない
    const t = new RepTracker('curl')
    const frames = repPath({ top: 165, bottoms: [80], downSec: 1.0, upSec: 1.5 })
    const r = run(t, frames, (f) => curlPose(f.angle, 5, 3)).last.reps[0]
    expect(issueCodes(r)).not.toContain('fast-down')
    expect(r.eccentricSec).toBeGreaterThan(1.2)
    expect(r.eccentricSec).toBeLessThan(1.8)
  })
  it('140° と 40° を往復すると、数えたうえで partial-bottom で 25 点減点', () => {
    const t = new RepTracker('curl')
    const frames = repPath({ top: 140, bottoms: [40], downSec: 1.2, upSec: 1.5 })
    const { last } = run(t, frames, (f) => curlPose(f.angle, 5, 3))
    expect(last.reps).toHaveLength(1)
    expect(issueCodes(last.reps[0])).toEqual(['partial-bottom'])
    expect(last.reps[0].score).toBe(75)
    expect(last.reps[0].issues[0].message).toBe('腕を伸ばしきれていない')
  })
  it('155° まで伸ばせば partial-bottom にならない', () => {
    const t = new RepTracker('curl')
    const frames = repPath({ top: 155, bottoms: [40], downSec: 1.2, upSec: 1.5 })
    const { last } = run(t, frames, (f) => curlPose(f.angle, 5, 3))
    expect(last.reps).toHaveLength(1)
    expect(last.reps[0].issues).toEqual([])
  })
  it('120° までしか曲げ始めない小さな動きはレップにならない', () => {
    const t = new RepTracker('curl')
    const frames = repPath({ top: 165, bottoms: [115], downSec: 1.2, upSec: 1.5 })
    expect(run(t, frames, (f) => curlPose(f.angle, 5, 3)).last.reps).toHaveLength(0)
  })
  it('上まで曲げないと partial-top で 10 点減点', () => {
    const t = new RepTracker('curl')
    const { last } = run(t, path(80), (f) => curlPose(f.angle, 5, 3))
    expect(issueCodes(last.reps[0])).toEqual(['partial-top'])
    expect(last.reps[0].score).toBe(90)
  })
  it('肘が前後に動くと swing で 15 点減点', () => {
    const t = new RepTracker('curl')
    const { last } = run(t, path(40), (f) => curlPose(f.angle, 5 + 60 * f.progress, 3))
    expect(issueCodes(last.reps[0])).toEqual(['swing'])
    expect(last.reps[0].score).toBe(85)
  })
  it('上体が揺れると body-english で 10 点減点', () => {
    const t = new RepTracker('curl')
    const { last } = run(t, path(40), (f) => curlPose(f.angle, 5, 3 + 40 * f.progress))
    expect(issueCodes(last.reps[0])).toEqual(['body-english'])
    expect(last.reps[0].score).toBe(90)
  })
})

describe('summarizeSet', () => {
  const rep = (over: Partial<RepResult>): RepResult => ({
    index: 1, score: 100, romDeg: 100, eccentricSec: 2, concentricSec: 1, minAngle: 70, maxAngle: 170,
    issues: [], ...over,
  })
  const iss = (code: string, penalty = 10) => ({ code, message: code, fix: '', penalty })

  it('レップ0なら全部 0', () => {
    expect(summarizeSet([])).toEqual({ reps: 0, avgScore: 0, mainIssues: [], lengthenedOk: false })
  })
  it('平均点は四捨五入、issue は回数の多い順に最大3件でまとめる', () => {
    const reps = [
      rep({ score: 70, issues: [iss('a'), iss('b')] }),
      rep({ score: 85, issues: [iss('b'), iss('c')] }),
      rep({ score: 90, issues: [iss('b'), iss('d'), iss('a')] }),
    ]
    const s = summarizeSet(reps)
    expect(s.reps).toBe(3)
    expect(s.avgScore).toBe(82) // 81.67
    expect(s.mainIssues.map((i) => i.code)).toEqual(['b', 'a', 'c'])
  })
  it('romPct があれば全レップ 0.9 以上で lengthenedOk', () => {
    expect(summarizeSet([rep({ romPct: 1 }), rep({ romPct: 0.9 })]).lengthenedOk).toBe(true)
    expect(summarizeSet([rep({ romPct: 1 }), rep({ romPct: 0.89 })]).lengthenedOk).toBe(false)
  })
  it('romPct がなければ種目ごとに shallow / partial-bottom で判定する', () => {
    const shallow = [rep({ issues: [iss('shallow')] })]
    const partial = [rep({ issues: [iss('partial-bottom')] })]
    expect(summarizeSet(shallow, 'squat').lengthenedOk).toBe(false)
    expect(summarizeSet(shallow, 'bench').lengthenedOk).toBe(false)
    expect(summarizeSet(shallow, 'curl').lengthenedOk).toBe(true)
    expect(summarizeSet(partial, 'curl').lengthenedOk).toBe(false)
    expect(summarizeSet(partial, 'squat').lengthenedOk).toBe(true)
    // 種目なしは両方を見る
    expect(summarizeSet(shallow).lengthenedOk).toBe(false)
    expect(summarizeSet(partial).lengthenedOk).toBe(false)
    expect(summarizeSet([rep({})]).lengthenedOk).toBe(true)
  })
})

describe('formKeyFor / setupGuide', () => {
  const ex = (name: string) => ({ name }) as Exercise
  it('種目名から種目キーを決める', () => {
    expect(formKeyFor(ex('バーベルスクワット'))).toBe('squat')
    expect(formKeyFor(ex('ブルガリアンスクワット'))).toBe('bss')
    expect(formKeyFor(ex('スプリットスクワット'))).toBeUndefined()
    expect(formKeyFor(ex('ベンチプレス'))).toBe('bench')
    expect(formKeyFor(ex('ダンベルベンチプレス'))).toBeUndefined()
    expect(formKeyFor(ex('インクラインベンチプレス'))).toBeUndefined()
    expect(formKeyFor(ex('バーベルカール'))).toBe('curl')
    expect(formKeyFor(ex('レッグカール'))).toBeUndefined()
    expect(formKeyFor(ex('ラットプルダウン'))).toBe('pulldown')
  })
  it('追加6種目の名前判定', () => {
    expect(formKeyFor(ex('ルーマニアンデッドリフト'))).toBe('rdl')
    expect(formKeyFor(ex('スティッフレッグドデッドリフト'))).toBe('rdl')
    expect(formKeyFor(ex('デッドリフト'))).toBeUndefined()
    expect(formKeyFor(ex('ショルダープレス'))).toBe('ohp')
    expect(formKeyFor(ex('ダンベルショルダープレス'))).toBe('ohp')
    expect(formKeyFor(ex('サイドレイズ'))).toBe('lateral')
    expect(formKeyFor(ex('ラテラルレイズ'))).toBe('lateral')
    expect(formKeyFor(ex('カーフレイズ'))).toBeUndefined()
    expect(formKeyFor(ex('オーバーヘッドエクステンション'))).toBe('ohext')
    expect(formKeyFor(ex('ブルガリアンスクワット'))).toBe('bss')
  })
  it('撮影のしかたが全種目にある', () => {
    const all: FormExerciseKey[] = ['squat', 'bench', 'curl', 'rdl', 'ohp', 'lateral', 'pulldown', 'ohext', 'bss']
    for (const k of all) expect(setupGuide(k).length).toBeGreaterThan(10)
    expect(setupGuide('squat')).toContain('真横')
    // サイドレイズだけ正面、ほかの新種目は真横
    expect(setupGuide('lateral')).toContain('正面')
    for (const k of ['rdl', 'ohp', 'pulldown', 'ohext', 'bss'] as FormExerciseKey[]) expect(setupGuide(k)).toContain('真横')
  })
})

describe('縦横比の補正', () => {
  it('縦長 3:4 の映像で、補正しないと膝角度がずれ、補正すると実際の角度に戻る', async () => {
    const { jointAngle, toAspectCorrected } = await import('./geometry')
    const W = 3, H = 4 // 画像の幅と高さ（同じ単位）
    // 実空間で膝が 115° に曲がった3点（股関節・膝・足首）
    const rad = (115 * Math.PI) / 180
    const knee = { x: 1.5, y: 2.4 }
    const hip = { x: knee.x - 0.8, y: knee.y }
    const ankle = { x: knee.x - 0.8 * Math.cos(rad), y: knee.y + 0.8 * Math.sin(rad) }
    expect(Math.round(jointAngle(hip, knee, ankle))).toBe(115)
    // MediaPipe と同じく、x を幅・y を高さで割って正規化する
    const norm = [hip, knee, ankle].map(p => ({ x: p.x / W, y: p.y / H }))
    expect(Math.abs(jointAngle(norm[0], norm[1], norm[2]) - 115)).toBeGreaterThan(5)
    const fixed = toAspectCorrected(norm, W / H)
    expect(Math.round(jointAngle(fixed[0], fixed[1], fixed[2]))).toBe(115)
  })

  it('正方形（縦横比 1）や不正な値では何もしない', async () => {
    const { toAspectCorrected } = await import('./geometry')
    const pose = [{ x: 0.3, y: 0.4 }]
    expect(toAspectCorrected(pose, 1)).toBe(pose)
    expect(toAspectCorrected(pose, 0)).toBe(pose)
    expect(toAspectCorrected(pose, Number.NaN)).toBe(pose)
  })
})

describe('baselineFrom', () => {
  it('計測値に体幹の前傾があれば基準に含める', () => {
    const base = { index: 1, score: 100, romDeg: 90, eccentricSec: 2, concentricSec: 1, minAngle: 80, maxAngle: 170, issues: [] }
    expect(baselineFrom(base)).toEqual({ romDeg: 90, minAngle: 80, maxAngle: 170 })
    expect(baselineFrom({ ...base, metrics: { confidence: 1, view: 'side', viewOk: 'ok', trunkLeanMax: 42 } }))
      .toEqual({ romDeg: 90, minAngle: 80, maxAngle: 170, trunkLeanMax: 42 })
  })
})

/** 余弦状の速度の動き（伸びきりの近くほどゆっくり）。下ろす・上げるの真の秒数を指定する */
function cosinePath(o: { top: number; bottom: number; downSec: number; upSec: number; fps?: number }): PathFrame[] {
  const dt = 1000 / (o.fps ?? 30)
  const out: PathFrame[] = []
  let t = 1000
  const push = (angle: number) => {
    out.push({ t, angle, progress: Math.min(1, Math.max(0, (o.top - angle) / (o.top - o.bottom))) })
    t += dt
  }
  const hold = (sec: number, angle: number) => {
    for (let i = 0; i < Math.round(sec * 30); i++) push(angle)
  }
  const move = (from: number, to: number, sec: number) => {
    const n = Math.round(sec * 30)
    for (let i = 1; i <= n; i++) push(from + ((to - from) * (1 - Math.cos((Math.PI * i) / n))) / 2)
  }
  hold(0.7, o.top)
  move(o.top, o.bottom, o.downSec)
  move(o.bottom, o.top, o.upSec)
  hold(0.7, o.top)
  return out
}

/**
 * 余弦状の動きで、伸びきりから TOP_TOLERANCE（3°）以内にいる時間。計測は topPeak − 3° を切った時点から始まるので、
 * 真の秒数からこの分だけ短く出るのが仕様どおり（range は動きの全角度幅）。
 */
const toleranceLoss = (sec: number, range: number) => (sec / Math.PI) * Math.acos(1 - (2 * 3) / range)

describe('下ろす・上げる秒数の計測（余弦状の動き）', () => {
  const cases: [number, number][] = [[1.0, 1.0], [1.3, 1.3], [2.0, 1.5], [3.0, 1.2]]
  it.each(cases)('スクワット：下ろす %f 秒・上げる %f 秒を ±0.1 秒で測る', (down, up) => {
    const t = new RepTracker('squat')
    const { last } = run(t, cosinePath({ top: 170, bottom: 80, downSec: down, upSec: up }), (f) => squatPose(f.angle, 20))
    expect(last.reps).toHaveLength(1)
    // 下ろす：伸びきり 3° 分だけ始まりが遅れる。上げる：終わりが 3° 手前で数える
    expect(Math.abs(last.reps[0].eccentricSec - (down - toleranceLoss(down, 90)))).toBeLessThan(0.1)
    expect(Math.abs(last.reps[0].concentricSec - (up - toleranceLoss(up, 90)))).toBeLessThan(0.1)
    // 真の秒数との比は 0.85〜1（変更前は約 0.67）
    expect(last.reps[0].eccentricSec / down).toBeGreaterThan(0.85)
    expect(last.reps[0].eccentricSec / down).toBeLessThanOrEqual(1)
    expect(last.reps[0].concentricSec / up).toBeGreaterThan(0.85)
  })
  it('1.3 秒かけて余弦状に下ろしたスクワットで fast-down が出ない', () => {
    const t = new RepTracker('squat')
    const { last } = run(t, cosinePath({ top: 170, bottom: 80, downSec: 1.3, upSec: 1.3 }), (f) => squatPose(f.angle, 20))
    expect(issueCodes(last.reps[0])).not.toContain('fast-down')
  })
  it.each(cases)('カール（向きが逆の種目）：上げる %f 秒・下ろす %f 秒を ±0.1 秒で測る', (lift, lower) => {
    // カールは角度が減る側が「上げる」動作。top は 160°
    const t = new RepTracker('curl')
    const { last } = run(t, cosinePath({ top: 160, bottom: 50, downSec: lift, upSec: lower }), (f) => curlPose(f.angle, 0, 0))
    expect(last.reps).toHaveLength(1)
    expect(Math.abs(last.reps[0].concentricSec - (lift - toleranceLoss(lift, 110)))).toBeLessThan(0.1)
    expect(Math.abs(last.reps[0].eccentricSec - (lower - toleranceLoss(lower, 110)))).toBeLessThan(0.1)
    expect(last.reps[0].concentricSec / lift).toBeGreaterThan(0.85)
    expect(last.reps[0].eccentricSec / lower).toBeGreaterThan(0.85)
  })
  it('動画の最後で伸びきりに戻る途中でも flush で確定でき、レップが消えない', () => {
    const t = new RepTracker('squat')
    const frames = cosinePath({ top: 170, bottom: 80, downSec: 1.3, upSec: 1.3 })
    // 上の位置（160°）を超えた直後でフレームを打ち切る
    const cut = frames.findIndex((f, i) => i > 60 && f.angle > 161)
    run(t, frames.slice(0, cut + 1), (f) => squatPose(f.angle, 20))
    expect(t.flush()).toHaveLength(1)
  })
  it('2回目を 165°（開始 170°）で止めたあと、姿勢なしのコマが続いても時間切れで確定して2回になる', () => {
    const t = new RepTracker('squat')
    const first = cosinePath({ top: 170, bottom: 80, downSec: 1.3, upSec: 1.3 })
    run(t, first, (f) => squatPose(f.angle, 20))
    let now = first[first.length - 1].t
    // 2回目：170 → 80 → 165 で止める
    const frames = cosinePath({ top: 170, bottom: 80, downSec: 1.3, upSec: 1.3 })
    for (const f of frames) {
      if (f.t === 0 && frames.indexOf(f) === 0) continue
      const a = f.angle > 165 && f.t > 1500 ? 165 : f.angle
      t.push(squatPose(a, 20), now + f.t)
    }
    now += frames[frames.length - 1].t
    for (let i = 0; i < 90; i++) {
      now += 33
      t.push(undefined, now)
    }
    expect(t.flush()).toHaveLength(2)
    // 見えないコマのあいだに確定している（flush 前に reps へ入っている）
    const t2 = new RepTracker('squat')
    run(t2, first, (f) => squatPose(f.angle, 20))
    let n2 = first[first.length - 1].t
    for (const f of frames.slice(1)) t2.push(squatPose(f.angle > 165 && f.t > 1500 ? 165 : f.angle, 20), n2 + f.t)
    n2 += frames[frames.length - 1].t
    let last = t2.push(undefined, n2 + 33)
    for (let i = 2; i < 90; i++) last = t2.push(undefined, n2 + 33 * i)
    expect(last.reps).toHaveLength(2)
  })
})

describe('側が入れ替わる種目（カール）の最下点', () => {
  it('肘 80° 未満のコマだけ右側が見えても、最小角は本来の値に近く、fast-down は付かない', () => {
    const t = new RepTracker('curl')
    const frames = cosinePath({ top: 160, bottom: 50, downSec: 1.3, upSec: 1.3 })
    const { last } = run(t, frames, (f) => {
      const pose = curlPose(f.angle, 0, 0)
      const rightOnly = f.angle < 80
      return setVisibility(setVisibility(combineSides(pose, pose), 'left', rightOnly ? 0.2 : 0.9), 'right', rightOnly ? 0.9 : 0.3)
    })
    expect(last.reps).toHaveLength(1)
    expect(last.reps[0].minAngle).toBeLessThan(56)
    expect(issueCodes(last.reps[0])).not.toContain('fast-down')
  })
})

describe('ライブ撮影：同じコマを何度も入れない', () => {
  it('FrameGate は同じ時刻・過去の時刻を捨て、進んだ時刻だけを通す', () => {
    const g = new FrameGate()
    expect([100, 100, 100, 100, 133, 133, 120, 166].map((v) => g.accept(v))).toEqual([
      true, false, false, false, true, false, false, true,
    ])
    g.reset()
    expect(g.accept(100)).toBe(true)
  })
  it('frameTimeMs は mediaTime（秒）→ captureTime（ミリ秒）→ 代わりの時刻の順に使う', () => {
    expect(frameTimeMs({ mediaTime: 1.5, captureTime: 900 }, 5)).toBe(1500)
    expect(frameTimeMs({ captureTime: 900 }, 5)).toBe(900)
    expect(frameTimeMs({}, 5)).toBe(5)
    expect(frameTimeMs(undefined, 5)).toBe(5)
  })
  it('同じコマを4回入れようとしても1回しか入らず、滑らかなレップにスティッキングポイントが出ない', () => {
    const frames = cosinePath({ top: 170, bottom: 80, downSec: 1.5, upSec: 1.3 })
    const once = new RepTracker('squat')
    run(once, frames, (f) => squatPose(f.angle, 20))
    const gated = new RepTracker('squat')
    const gate = new FrameGate()
    let pushed = 0
    let last: FrameResult | undefined
    for (const f of frames) {
      // 画面更新（120Hz）がカメラ（30fps）より速い：同じコマが4回来る
      for (let k = 0; k < 4; k++) {
        if (!gate.accept(f.t)) continue
        pushed++
        last = gated.push(squatPose(f.angle, 20), f.t)
      }
    }
    expect(pushed).toBe(frames.length)
    expect(last?.reps).toHaveLength(1)
    expect(last?.reps[0].metrics?.stickingAngle).toBeUndefined()
    expect(last?.reps[0].eccentricSec).toBe(once.flush()[0].eccentricSec)
  })
})

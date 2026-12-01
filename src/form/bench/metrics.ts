/**
 * 試験専用：評価指標（仕様 4 章）。行（セット・レップ）から、表（Section）を作る。
 * - 回数：セット一致率、レップの対応付けの適合率・再現率（answerKey.matchReps の結果を使う）、ずれの分布
 * - 最下点の角度：3D の真値 a・ノイズなしの 2D 投影 b・計測値 c。幾何の誤差 b−a、推定の誤差 c−b、合計 c−a
 *   （偏り・SD・MAE・絶対誤差の 95 パーセンタイル・一致の範囲・セット単位のブートストラップ区間）
 * - テンポ：下ろす・上げる秒数の比（計測／真、定義 B）、最下点の時刻のずれ
 * - 崩れ：種目 × code ごとの程度別の検出率、境目を除いた適合率・再現率、誤検出率、判定しなかった割合（カバー率）
 * - 撮影の判定（置き場所の混同行列・向き・worldTrust）、信頼度の帯ごとの誤差
 * 数値はアプリの値ではなく、合成データでの「測り方の特性」。角度の絶対値の補正には使わない（仕様 5.1 節）。
 */
import { SAFETY_CODES } from '../advice'
import { viewKindFromPhi } from '../measure'
import { LEVELS } from '../sim/faults'
import type { FaultLevel } from '../sim/faults'
import type { Ex } from '../sim/types'
import { codesOf } from './runner'
import type { RepRow, SetRow } from './runner'

export interface Section {
  id: string
  title: string
  note?: string
  headers: string[]
  rows: (string | number)[][]
}

// ---- 統計の小道具 ----
export const mean = (xs: number[]): number => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : NaN)
export function sd(xs: number[]): number {
  if (xs.length < 2) return NaN
  const m = mean(xs)
  return Math.sqrt(xs.reduce((s, x) => s + (x - m) ** 2, 0) / (xs.length - 1))
}
export function percentile(xs: number[], p: number): number {
  if (!xs.length) return NaN
  const s = [...xs].sort((a, b) => a - b)
  const i = (s.length - 1) * p
  const lo = Math.floor(i)
  const hi = Math.ceil(i)
  return s[lo] + (s[hi] - s[lo]) * (i - lo)
}
export const median = (xs: number[]): number => percentile(xs, 0.5)
const f = (v: number, d = 2): string => (Number.isFinite(v) ? v.toFixed(d) : '-')
const pct = (num: number, den: number, d = 1): string => (den > 0 ? `${((100 * num) / den).toFixed(d)}%` : '-')

export function groupBy<T>(xs: T[], key: (x: T) => string): Map<string, T[]> {
  const m = new Map<string, T[]>()
  for (const x of xs) {
    const k = key(x)
    const a = m.get(k)
    if (a) a.push(x)
    else m.set(k, [x])
  }
  return m
}

/** セット単位のブートストラップで、statistic の 95% 区間を出す */
export function bootstrapCI(reps: RepRow[], stat: (rs: RepRow[]) => number, B = 200): [number, number] {
  const bySet = [...groupBy(reps, r => String(r.s.seed)).values()]
  if (bySet.length < 5) return [NaN, NaN]
  let seed = 12345
  const rnd = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 4294967296
  }
  const vals: number[] = []
  for (let b = 0; b < B; b++) {
    const pick: RepRow[] = []
    for (let i = 0; i < bySet.length; i++) pick.push(...bySet[Math.floor(rnd() * bySet.length)])
    vals.push(stat(pick))
  }
  return [percentile(vals, 0.025), percentile(vals, 0.975)]
}

const maeOf = (rs: RepRow[], pick: (r: RepRow) => number) => mean(rs.map(r => Math.abs(pick(r))))
const finiteRep = (r: RepRow) => Number.isFinite(r.c) && Number.isFinite(r.a) && Number.isFinite(r.b)

const PHI_BANDS = ['0-10', '10-20', '20-30', '30-45', '45+']
const bandOrder = (k: string) => PHI_BANDS.indexOf(k)

export interface Data {
  sets: SetRow[]
  reps: RepRow[]
}

const sortedKeys = (m: Map<string, unknown>, order?: (k: string) => number) =>
  [...m.keys()].sort((a, b) => (order ? order(a) - order(b) : a < b ? -1 : 1))

// ---------------------------------------------------------------------------
// 回数
// ---------------------------------------------------------------------------
export function countSection(d: Data): Section {
  const rows: (string | number)[][] = []
  const add = (label: string, band: string, ss: SetRow[]) => {
    if (!ss.length) return
    const ok = ss.filter(s => s.ok).length
    const nTrue = ss.reduce((s, x) => s + x.nTrue, 0)
    const nApp = ss.reduce((s, x) => s + x.nApp, 0)
    const mt = ss.reduce((s, x) => s + x.matched, 0)
    const diff = (lo: number, hi: number) => ss.filter(s => s.nApp - s.nTrue >= lo && s.nApp - s.nTrue <= hi).length
    const p = nApp ? mt / nApp : NaN
    const r = nTrue ? mt / nTrue : NaN
    rows.push([
      label, band, ss.length, pct(ok, ss.length), f(p, 3), f(r, 3), f((2 * p * r) / (p + r), 3),
      pct(diff(-99, -2), ss.length, 0), pct(diff(-1, -1), ss.length, 0), pct(diff(0, 0), ss.length, 0), pct(diff(1, 1), ss.length, 0), pct(diff(2, 99), ss.length, 0),
    ])
  }
  const byEx = groupBy(d.sets, s => s.ex)
  for (const ex of sortedKeys(byEx)) {
    add(ex, '全体', byEx.get(ex)!)
    const byBand = groupBy(byEx.get(ex)!, s => s.phiBand)
    for (const b of sortedKeys(byBand, bandOrder)) add(ex, `φ ${b}`, byBand.get(b)!)
  }
  add('全種目', '全体', d.sets)
  return {
    id: 'count', title: '回数（種目 × φ の帯）',
    note: 'セット一致率＝数えた回数が真の回数と同じセットの割合。適合率・再現率は最下点の時刻が ±0.5 秒以内（answerKey.matchReps）で対応づけたレップ。ずれ＝アプリ−真。',
    headers: ['種目', '帯', 'セット数', 'セット一致率', '適合率', '再現率', 'F1', 'ずれ≦−2', 'ずれ−1', 'ずれ0', 'ずれ+1', 'ずれ≧+2'],
    rows,
  }
}

// ---------------------------------------------------------------------------
// 最下点の角度
// ---------------------------------------------------------------------------
export function angleSections(d: Data): Section[] {
  const mk = (id: string, title: string, groupKey: (r: RepRow) => string, order?: (k: string) => number): Section => {
    const rows: (string | number)[][] = []
    const byEx = groupBy(d.reps.filter(finiteRep), r => r.s.ex)
    for (const ex of sortedKeys(byEx)) {
      const groups = groupBy(byEx.get(ex)!, groupKey)
      const keys = sortedKeys(groups, order)
      const line = (label: string, rs: RepRow[]) => {
        const e3 = rs.map(r => r.c - r.a)
        const m = mean(e3)
        const s = sd(e3)
        const geo = rs.map(r => r.b - r.a)
        const est = rs.map(r => r.c - r.b)
        const ci = bootstrapCI(rs, x => maeOf(x, r => r.c - r.a), 100)
        rows.push([
          ex, label, rs.length, f(m), f(s), f(maeOf(rs, r => r.c - r.a)), `${f(ci[0], 1)}〜${f(ci[1], 1)}`, f(percentile(e3.map(Math.abs), 0.95), 1),
          `${f(m - 1.96 * s, 1)}〜${f(m + 1.96 * s, 1)}`,
          f(mean(geo)), f(mean(geo.map(Math.abs))), f(mean(est)), f(mean(est.map(Math.abs))),
        ])
      }
      line('全体', byEx.get(ex)!)
      for (const k of keys) line(k, groups.get(k)!)
    }
    return {
      id, title,
      note: '角度は最下点（主関節が最小）の内角（度）。合計＝計測−3D真値（c−a）、幾何＝2D投影−3D真値（b−a）、推定＝計測−2D投影（c−b）。MAE の区間はセット単位のブートストラップ（100 回）。',
      headers: ['種目', '帯', 'レップ数', '偏り(c−a)', 'SD', 'MAE(c−a)', 'MAE 95%区間', '絶対誤差の p95', '一致の範囲', '幾何の偏り(b−a)', '幾何MAE', '推定の偏り(c−b)', '推定MAE'],
      rows,
    }
  }
  const out = [mk('angle-phi', '最下点の角度の誤差（種目 × φ の帯）', r => `φ ${r.s.phiBand}`, k => bandOrder(k.replace('φ ', '')))]
  // 偏りの角度依存（c−a を a に回帰）
  const rows: (string | number)[][] = []
  const byEx = groupBy(d.reps.filter(finiteRep), r => r.s.ex)
  for (const ex of sortedKeys(byEx)) {
    const rs = byEx.get(ex)!.filter(r => r.s.phiBand === '0-10' || r.s.phiBand === '10-20')
    if (rs.length < 10) continue
    const xs = rs.map(r => r.a)
    const ys = rs.map(r => r.c - r.a)
    const mx = mean(xs)
    const my = mean(ys)
    const sxx = xs.reduce((s, x) => s + (x - mx) ** 2, 0)
    const sxy = xs.reduce((s, x, i) => s + (x - mx) * (ys[i] - my), 0)
    const slope = sxx > 0 ? sxy / sxx : NaN
    rows.push([ex, rs.length, f(slope, 3), f(my - slope * mx, 1), f(Math.min(...xs), 0), f(Math.max(...xs), 0)])
  }
  out.push({
    id: 'angle-reg', title: '偏りの角度依存（φ のずれ 20° 未満のレップで、誤差 c−a を 3D真値 a に回帰）',
    note: '傾きが負＝角度が小さい（深い）ほど誤差 c−a が大きい（浅く出る）方向。0 に近いほど角度に依らない。',
    headers: ['種目', 'レップ数', '傾き', '切片(度)', 'a の最小', 'a の最大'], rows,
  })
  out.push(mk('angle-fps', '最下点の角度の誤差（種目 × fps）', r => `${r.s.fps}fps`))
  out.push(mk('angle-smooth', '最下点の角度の誤差（種目 × 平滑化）', r => `平滑化 ${r.s.smoothing}`))
  return out
}

// ---------------------------------------------------------------------------
// テンポ
// ---------------------------------------------------------------------------
export function tempoSection(d: Data): Section {
  const rows: (string | number)[][] = []
  const valid = d.reps.filter(r => r.eB > 0 && r.cB > 0 && Number.isFinite(r.ta) && r.ea > 0 && r.ca > 0)
  const byEx = groupBy(valid, r => r.s.ex)
  for (const ex of sortedKeys(byEx)) {
    const byFps = groupBy(byEx.get(ex)!, r => `${r.s.fps}fps`)
    const line = (label: string, rs: RepRow[]) => {
      const re = rs.map(r => r.ea / r.eB)
      const rc = rs.map(r => r.ca / r.cB)
      const reA = rs.map(r => r.ea / Math.max(0.05, r.eA))
      const rcA = rs.map(r => r.ca / Math.max(0.05, r.cA))
      rows.push([
        ex, label, rs.length, f(median(re)), `${f(percentile(re, 0.1))}〜${f(percentile(re, 0.9))}`,
        f(median(rc)), `${f(percentile(rc, 0.1))}〜${f(percentile(rc, 0.9))}`,
        f(mean(rs.map(r => 1000 * Math.abs(r.ea - r.eB))), 0), f(mean(rs.map(r => 1000 * Math.abs(r.ca - r.cB))), 0),
        f(median(reA)), f(median(rcA)), f(median(rs.map(r => 1000 * (r.ta - r.tt))), 0),
      ])
    }
    line('全体', byEx.get(ex)!)
    for (const k of sortedKeys(byFps)) line(k, byFps.get(k)!)
  }
  return {
    id: 'tempo', title: 'テンポ（下ろす・上げる秒数の比＝計測／真、種目 × fps）',
    note: '真の区切りは定義 B（アプリと同じ：伸びきり−3° を下回った最後〜最下点（止めの中央）〜上回った最初）。定義 A（角速度が最大の 5% を超えた時刻）との比は右の 2 列。最下点の時刻のずれは「アプリ−真（止めの中央）」で、止めがあると片側にずれる（アプリは止めの最後のコマを取る）。',
    headers: ['種目', '帯', 'レップ数', '下ろす比 中央値', '10〜90%', '上げる比 中央値', '10〜90%', '下ろす 絶対誤差 ms', '上げる 絶対誤差 ms', '下ろす比(定義A)', '上げる比(定義A)', '最下点の時刻のずれ ms'],
    rows,
  }
}

// ---------------------------------------------------------------------------
// 崩れ
// ---------------------------------------------------------------------------
interface FaultCell {
  ex: Ex
  code: string
  /** [level][judged? 0/1][detected 0/1] の件数 */
  n: number[][][]
  matched: number
}

function faultCells(d: Data, opts: { col?: 'dt' | 'dtP'; sets?: (s: SetRow) => boolean } = {}): FaultCell[] {
  const out: FaultCell[] = []
  const col = opts.col ?? 'dt'
  const byEx = groupBy(opts.sets ? d.reps.filter(r => opts.sets!(r.s)) : d.reps, r => r.s.ex)
  for (const [ex, rs] of byEx) {
    const codes = codesOf(ex as Ex)
    codes.forEach((code, ci) => {
      const n = LEVELS.map(() => [[0, 0], [0, 0]])
      for (const r of rs) {
        const lvl = Number(r.lv[ci])
        const jd = r.jd[ci] === '1' ? 1 : 0
        const dt = r[col][ci] === '1' ? 1 : 0
        n[lvl][jd][dt]++
      }
      out.push({ ex: ex as Ex, code, n, matched: rs.length })
    })
  }
  return out.sort((a, b) => (a.ex === b.ex ? (a.code < b.code ? -1 : 1) : a.ex < b.ex ? -1 : 1))
}

const levelIdx = (l: FaultLevel) => LEVELS.indexOf(l)
const judgedN = (c: FaultCell, l: FaultLevel) => c.n[levelIdx(l)][1][0] + c.n[levelIdx(l)][1][1]
const detN = (c: FaultCell, l: FaultLevel) => c.n[levelIdx(l)][1][1]

function faultRow(c: FaultCell): (string | number)[] {
  const tp = detN(c, 'clear')
  const fp = detN(c, 'none') + detN(c, 'mild')
  const pos = judgedN(c, 'clear')
  const neg = judgedN(c, 'none') + judgedN(c, 'mild')
  const judged = (['none', 'mild', 'borderline', 'clear'] as FaultLevel[]).reduce((s, l) => s + judgedN(c, l), 0)
  const rate = (l: FaultLevel) => `${pct(detN(c, l), judgedN(c, l), 0)} (${judgedN(c, l)})`
  const wrongDet = (['none', 'mild', 'borderline', 'clear'] as FaultLevel[]).reduce((s, l) => s + c.n[levelIdx(l)][0][1], 0)
  return [
    c.ex, c.code, rate('none'), rate('mild'), rate('borderline'), rate('clear'),
    tp + fp > 0 ? f(tp / (tp + fp), 2) : '-', pos > 0 ? f(tp / pos, 2) : '-', neg > 0 ? pct(detN(c, 'none'), judgedN(c, 'none')) : '-',
    pct(judged, c.matched, 0), wrongDet,
  ]
}

const FAULT_HEADERS = ['種目', 'code', '検出率:なし(件)', '軽い(件)', '境目(件)', 'はっきり(件)', '適合率', '再現率', '誤検出率(なし)', 'カバー率', '判定外なのに出た数']

export function faultSections(d: Data): Section[] {
  const cells = faultCells(d)
  const note = '検出率＝「判定の対象になったレップ」のうち、その崩れが出た割合（括弧は判定の対象の件数）。適合率・再現率は境目を除く（はっきり＝正、なし・軽い＝負）。カバー率＝信頼度・置き場所・（安全は推定の割合・外反は正面）の条件を通って判定の対象になったレップの割合（判定しなかったレップは見逃しに混ぜない）。ラベルは 3D の真値と設計値の境界から決めた（アプリのしきい値ではない）。'
  const normal = cells.filter(c => !SAFETY_CODES.includes(c.code))
  const safety = cells.filter(c => SAFETY_CODES.includes(c.code))
  const out: Section[] = [
    { id: 'faults', title: '崩れの検出（種目 × code、程度別）', note, headers: FAULT_HEADERS, rows: normal.map(faultRow) },
    {
      id: 'faults-safety', title: '安全に関わる崩れ（hip-rise・knee-valgus・lean-back）',
      note: '「はっきり」の見逃し数と、なし・軽いでの誤検出率を別に出す。',
      headers: [...FAULT_HEADERS, 'はっきりの見逃し数', 'なし・軽いの誤検出率'],
      rows: safety.map(c => [
        ...faultRow(c), judgedN(c, 'clear') - detN(c, 'clear'),
        pct(detN(c, 'none') + detN(c, 'mild'), judgedN(c, 'none') + judgedN(c, 'mild')),
      ]),
    },
  ]
  // g2：安全に関わる崩れのサンプル数（真のラベル別・判定の対象別）と、自然な分布のセットだけの表
  const sc = cells.filter(c => SAFETY_CODES.includes(c.code))
  out.push({
    id: 'safety-counts', title: '安全に関わる崩れのサンプル数（レップ。ラベル別。括弧内は判定の対象になった数）',
    note: '強制で入れたセット（boosted）を含む全セットの数。目標は「はっきり」「なし」とも 300 レップ以上（真のレップの数。アプリが数えられなかったレップも含む）。knee-valgus は正面のセルでアプリがレップを数えられないので、数えたレップ・判定の対象は 0 になる。',
    headers: ['種目', 'code', 'なし(真のレップ)', 'はっきり(真のレップ)', 'なし(数えたレップ)', 'はっきり(数えたレップ)', 'なし(判定の対象)', 'はっきり(判定の対象)'],
    rows: sc.map(c => {
      const n = (l: FaultLevel) => c.n[levelIdx(l)].reduce((a, b) => a + b[0] + b[1], 0)
      const ci = codesOf(c.ex).indexOf(c.code)
      const tr = (l: FaultLevel) => d.sets.filter(s => s.ex === c.ex).reduce((a, s) => a + Number((s.truthLv ?? '').split(';')[ci]?.split(',')[levelIdx(l)] ?? 0), 0)
      return [c.ex, c.code, tr('none'), tr('clear'), n('none'), n('clear'), judgedN(c, 'none'), judgedN(c, 'clear')]
    }),
  })
  const nat = faultCells(d, { sets: s => s.boosted === 0 }).filter(c => SAFETY_CODES.includes(c.code))
  out.push({
    id: 'faults-safety-natural', title: '安全に関わる崩れ（自然な分布のセットだけ。強制で入れたセットを除く）',
    note: '強制で入れたセットを除いた表。適合率は、実際の発生の割合に近い値（強制で入れた分で水増しされない）。',
    headers: [...FAULT_HEADERS, 'はっきりの見逃し数', 'なし・軽いの誤検出率'],
    rows: nat.map(c => [
      ...faultRow(c), judgedN(c, 'clear') - detN(c, 'clear'),
      pct(detN(c, 'none') + detN(c, 'mild'), judgedN(c, 'none') + judgedN(c, 'mild')),
    ]),
  })
  // g2：自分の基準を渡したときの検出（基準が作れたセットだけ。同じセットの基準なしと並べる）
  const hb = (s: SetRow) => s.hasBase === 1
  const personalNote = '同じ人の基準セット（崩れなし 5 レップ）から自分の基準を作り、本番のセットに渡した。基準が作れたセット（hasBase=1）だけを、基準なし（上の表と同じ判定）と基準ありで並べる。'
  const noB = faultCells(d, { col: 'dt', sets: hb })
  const withB = faultCells(d, { col: 'dtP', sets: hb })
  out.push({ id: 'faults-base-without', title: '崩れの検出：基準なし（基準が作れたセットだけ）', note: personalNote, headers: FAULT_HEADERS, rows: noB.filter(c => !SAFETY_CODES.includes(c.code)).map(faultRow) })
  out.push({ id: 'faults-base-with', title: '崩れの検出：基準あり（自分の基準を渡した）', note: personalNote, headers: FAULT_HEADERS, rows: withB.filter(c => !SAFETY_CODES.includes(c.code)).map(faultRow) })
  return out
}

// ---------------------------------------------------------------------------
// 撮影の判定・信頼度
// ---------------------------------------------------------------------------
export function placementSections(d: Data): Section[] {
  const out: Section[] = []
  const levels = ['ok', 'caution', 'ng', 'hidden']
  const conf = (ss: SetRow[]): (string | number)[][] => {
    const t = ['ok', 'caution', 'ng']
    return t.map(tr => {
      const row = levels.map(j => ss.filter(s => s.plTruth === tr && s.plJudged === j).length)
      const tot = row.reduce((a, b) => a + b, 0)
      return [`真:${tr}`, ...row, tot, pct(row[t.indexOf(tr)], tot, 0)]
    })
  }
  out.push({
    id: 'placement', title: '置き場所の判定（真の段階 × アプリの判定、待機中の立位）',
    note: '真の段階は生成条件（φ・距離・傾き・余白・隠れ）にアプリのしきい値を当てたもの。傾きは傾きセンサーが使えるセットだけ真に含める。「一致率」は真と同じ段階を返した割合。',
    headers: ['', '判定:ok', 'caution', 'ng', 'hidden', '合計', '一致率'], rows: conf(d.sets),
  })
  const byEx = groupBy(d.sets, s => s.ex)
  const rows: (string | number)[][] = []
  for (const ex of sortedKeys(byEx)) {
    const ss = byEx.get(ex)!
    const same = ss.filter(s => s.plTruth === s.plJudged).length
    const lenient = ss.filter(s => s.plTruth === 'ng' && s.plJudged === 'ok').length
    const strict = ss.filter(s => s.plTruth === 'ok' && (s.plJudged === 'ng' || s.plJudged === 'hidden')).length
    rows.push([ex, ss.length, pct(same, ss.length, 0), lenient, strict])
  }
  out.push({ id: 'placement-ex', title: '置き場所の判定（種目別）', headers: ['種目', 'セット数', '一致率', '真ng→ok（見逃し）', '真ok→ng/hidden（厳しすぎ）'], rows })

  // 向き：φ の誤差と向きの種類
  const vrows: (string | number)[][] = []
  const kindOf = (phi: number) => viewKindFromPhi(phi)
  for (const ex of sortedKeys(byEx)) {
    const ss = byEx.get(ex)!.filter(s => s.phiApp >= 0)
    if (!ss.length) continue
    const e = ss.map(s => s.phiApp - s.phiTrue)
    const trusted = ss.filter(s => s.worldTrust === 1)
    const okKind = ss.filter(s => kindOf(s.phiTrue) === s.viewApp).length
    vrows.push([ex, ss.length, f(mean(e), 1), f(mean(e.map(Math.abs)), 1), pct(okKind, ss.length, 0), pct(trusted.length, ss.length, 0)])
  }
  out.push({
    id: 'view', title: '向き（φ の誤差と向きの種類）',
    note: 'φ はアプリが world から出した値（レップの中央値）。誤差＝アプリ−真。世界の崩れ（flat・noisy・flip）のセットも含む。',
    headers: ['種目', 'セット数', 'φ偏り(度)', 'φ MAE(度)', '向きの種類の正解率', 'world を信用した割合'], rows: vrows,
  })
  // worldTrust
  const w = (cond: (s: SetRow) => boolean) => d.sets.filter(cond)
  const okSets = w(s => s.worldOk === 1)
  const badSets = w(s => s.worldOk === 0)
  out.push({
    id: 'world', title: 'worldTrust（セット全体の判定）',
    note: '正常＝world に崩れ（flat・noisy・flip）が無いセット。真陽性率＝正常なセットで信用した割合、偽陽性率＝崩れたセットで信用した割合。',
    headers: ['', 'セット数', '信用した割合'],
    rows: [['world 正常', okSets.length, pct(okSets.filter(s => s.worldTrust === 1).length, okSets.length)], ['world 崩れ', badSets.length, pct(badSets.filter(s => s.worldTrust === 1).length, badSets.length)]],
  })
  // g2：world の崩れの種類別（flip は z の符号反転。アプリは |Δz| か符号の組だけを使うので無害のはず）
  const wrows: (string | number)[][] = []
  for (const k of ['none', 'flat', 'noisy', 'flip']) {
    const ss = d.sets.filter(s => (s.worldFault ?? (s.worldOk ? 'none' : 'unknown')) === k)
    if (ss.length) wrows.push([k, ss.length, pct(ss.filter(s => s.worldTrust === 1).length, ss.length)])
  }
  out.push({
    id: 'world-kind', title: 'worldTrust：world の崩れの種類別',
    note: 'flat＝z が 0 に潰れる、noisy＝z のノイズが大きい、flip＝z の符号が反転（アプリの使い方では無害：φ は |Δz|、lift3d は 2 つの骨の Δz の符号の組、world.ts の長さ・平坦の判定は符号に依らない）。「信用した割合」は none・flip で高いのが正しく、flat・noisy で低いのが正しい。worldTrust の偽陽性率は flat・noisy だけで見る。',
    headers: ['崩れの種類', 'セット数', '信用した割合'], rows: wrows,
  })
  // g2：置き場所の見逃し（真 ng → ok）の理由別
  const missed = d.sets.filter(s => s.plTruth === 'ng' && s.plJudged === 'ok')
  const ngReasons = (s: SetRow) => (s.plWhy ?? '-').split('+').filter(x => x.endsWith(':ng')).map(x => x.replace(':ng', ''))
  const reasonKeys = ['frame', 'far', 'view', 'tilt', 'hidden']
  const rrows: (string | number)[][] = []
  for (const k of reasonKeys) {
    const all = d.sets.filter(s => s.plTruth === 'ng' && ngReasons(s).includes(k))
    const only = all.filter(s => ngReasons(s).length === 1)
    const miss = all.filter(s => s.plJudged === 'ok')
    const missOnly = only.filter(s => s.plJudged === 'ok')
    rrows.push([k, all.length, only.length, miss.length, pct(miss.length, all.length), missOnly.length, pct(missOnly.length, only.length)])
  }
  out.push({
    id: 'placement-miss', title: '置き場所の見逃し（真 ng → アプリ ok）の理由別',
    note: `真の ng を決めた理由（その理由を含む）ごとの、アプリの見逃し。「単独」＝ ng の理由がその 1 つだけのセット。全体の見逃し ${missed.length} 件。向きの ng（view）は φ の判定がずれる可能性、枠・距離は生成器の真値の定義（ノイズなしの立位）とアプリの窓の判定の差。`,
    headers: ['真の ng の理由', 'セット数', 'うち単独', '見逃し', '見逃し率', '単独の見逃し', '単独の見逃し率'], rows: rrows,
  })
  const byPhi = groupBy(missed, s => s.phiBand)
  out.push({
    id: 'placement-miss-phi', title: '置き場所の見逃しの φ の帯',
    headers: ['φ の帯', '見逃し数'], rows: sortedKeys(byPhi, bandOrder).map(k => [k, byPhi.get(k)!.length]),
  })
  return out
}

export function confidenceSection(d: Data): Section {
  const bands: [string, number, number][] = [['0〜0.4', 0, 0.4], ['0.4〜0.6', 0.4, 0.6], ['0.6〜0.8', 0.6, 0.8], ['0.8〜1', 0.8, 1.01]]
  const rows: (string | number)[][] = []
  const rs0 = d.reps.filter(finiteRep)
  const byEx = groupBy(rs0, r => r.s.ex)
  for (const ex of [...sortedKeys(byEx), '全種目']) {
    const rs = ex === '全種目' ? rs0 : byEx.get(ex)!
    rows.push([ex, ...bands.map(([, lo, hi]) => {
      const x = rs.filter(r => r.conf >= lo && r.conf < hi)
      return `${f(maeOf(x, r => r.c - r.a), 1)} (${x.length})`
    })])
  }
  return {
    id: 'confidence', title: '信頼度の帯ごとの最下点の誤差 MAE(c−a)（括弧はレップ数）',
    note: '信頼度が下がるほど誤差が大きく、0.6 の足切りの上下で差があれば、足切りが働いている。',
    headers: ['種目', ...bands.map(b => b[0])], rows,
  }
}

// ---------------------------------------------------------------------------
// セル別・種目別のまとめ
// ---------------------------------------------------------------------------
export function summarySection(d: Data): Section {
  const rows: (string | number)[][] = []
  const byEx = groupBy(d.sets, s => s.ex)
  for (const ex of sortedKeys(byEx)) {
    const ss = byEx.get(ex)!
    const rs = d.reps.filter(r => r.s.ex === ex && finiteRep(r))
    const bad = rs.filter(r => r.use === 0).length
    rows.push([
      ex, ss.length, pct(ss.filter(s => s.ok).length, ss.length), f(mean(rs.map(r => r.c - r.a))), f(maeOf(rs, r => r.c - r.a)),
      f(mean(rs.map(r => r.c - r.b))), f(maeOf(rs, r => r.c - r.b)), pct(bad, rs.length, 0), f(mean(ss.map(s => s.ms)), 0),
    ])
  }
  return {
    id: 'summary', title: '種目ごとの要約（全セル・全セット）',
    note: '偏り・MAE は最下点の角度（c−a＝3D 真値に対する合計、c−b＝2D 投影に対する推定のみ）。判定外＝信頼度 0.6 未満または置き場所 ng のレップの割合。',
    headers: ['種目', 'セット数', 'セット一致率', '偏り(c−a)', 'MAE(c−a)', '偏り(c−b)', 'MAE(c−b)', '判定外のレップ', '1 セットの時間 ms'], rows,
  }
}

export function cellSection(d: Data, cellNames: Record<number, string>): Section {
  const rows: (string | number)[][] = []
  const byCell = groupBy(d.sets, s => String(s.cell))
  for (const k of sortedKeys(byCell, x => Number(x))) {
    const ss = byCell.get(k)!
    const rs = d.reps.filter(r => String(r.s.cell) === k && finiteRep(r))
    const e3 = rs.map(r => r.c - r.a)
    rows.push([
      `${k}:${cellNames[Number(k)] ?? ''}`, ss.length, pct(ss.filter(s => s.ok).length, ss.length), f(mean(e3)), f(maeOf(rs, r => r.c - r.a)),
      f(maeOf(rs, r => r.c - r.b)), f(mean(rs.map(r => r.conf))), pct(rs.filter(r => r.use === 0).length, rs.length, 0),
    ])
  }
  return {
    id: 'cells', title: '条件（セル）ごとの結果（9 種目をまとめたもの）',
    headers: ['セル', 'セット数', 'セット一致率', '偏り(c−a)', 'MAE(c−a)', 'MAE(c−b)', '信頼度の平均', '判定外のレップ'], rows,
  }
}

/** 真横の良い条件（φ<10°・30fps・平滑化あり・隠れなし）だけの要約。採用の基準（仕様 5.4）の比較に使う */
export function goodConditionSection(d: Data): Section {
  const good = (s: SetRow) => s.phiBand === '0-10' && s.fps === 30 && s.smoothing !== 'none' && s.occluded === 0
  const rows: (string | number)[][] = []
  const byEx = groupBy(d.sets.filter(good), s => s.ex)
  for (const ex of sortedKeys(byEx)) {
    const ss = byEx.get(ex)!
    const rs = d.reps.filter(r => r.s.ex === ex && good(r.s) && finiteRep(r))
    const ratio = rs.filter(r => r.eB > 0 && r.ea > 0).map(r => r.ea / r.eB)
    rows.push([ex, ss.length, pct(ss.filter(s => s.ok).length, ss.length), f(maeOf(rs, r => r.c - r.a)), f(mean(rs.map(r => r.c - r.a))), f(median(ratio))])
  }
  return {
    id: 'good', title: '真横の良い条件（φ<10°・30fps・平滑化あり・隠れなし）',
    headers: ['種目', 'セット数', 'セット一致率', 'MAE(c−a)', '偏り(c−a)', '下ろす比 中央値'], rows,
  }
}

export function buildSections(d: Data, cellNames: Record<number, string>): Section[] {
  return [
    summarySection(d), goodConditionSection(d), countSection(d), ...angleSections(d), tempoSection(d),
    ...faultSections(d), ...placementSections(d), confidenceSection(d), cellSection(d, cellNames),
  ]
}

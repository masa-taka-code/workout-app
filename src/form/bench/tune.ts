/**
 * 試験専用：調整の探索（tune）。合成ベンチを、調整の対象の定数を差し替えて何度も回し、結果を「対応のある比較」で並べる。
 *
 * 実行：npm run bench:tune -- --param BOTTOM_FIT_MS --values 0,67,100,150,200 --primary arm_bias
 *   （node の型消しで直接動かす。アプリのコードは import しない。ベンチ本体は子プロセスの vitest で回す）
 *
 * 手順（座標探索）：
 *  1. 今の値（既定）を基準として、tune の名前空間で走らせる（同じコード・同じ設定の結果は .tune-cache に残して使い回す）。
 *  2. 1 つ目の param の各値を、同じ乱数の種で走らせる。主指標と、採用の基準 T・B・S・C の指標を、セット単位のブートストラップで比べる。
 *  3. 目的関数＝主指標の「セルの下位 10%（悪い側）の平均」。B・S を破る値は候補から外す。
 *  4. 最良の値に固定して次の param へ。全 param を 1 周して止める（--rounds で最大 2 周）。
 *  5. 平らさの確認：最良の値の両隣でも、改善の 50% 以上が保たれていること。とがった最適値は採らない（表に印を付ける）。
 *  val・ood：--confirm（val）／--final（ood）で、最終の 1 組（--set A=1,B=x）だけを走らせる。台帳 bench-results/ledger.json に記録し、
 *  同じ組を同じ名前空間で 2 回以上見ようとしたら止める（--force で上書き。台帳に残る）。1 回に動かす param は 3 つまで。
 *  ood を見たあとに tune を回したら、次の ood は新しい名前空間（--ns ood2 …）にする。
 *
 * 数値はすべて作り物の姿勢データでの「測り方の特性」で、実機の誤差ではない。採用の基準の値は【設計値・暫定】。
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'

// ---------------------------------------------------------------------------
// 引数
// ---------------------------------------------------------------------------
interface Args {
  params: { name: string; values: string[]; primary?: string }[]
  scale: 'tune' | 'standard'
  exercises?: string[]
  primary: string
  ns: string
  confirm: boolean
  final: boolean
  force: boolean
  set?: Record<string, string>
  /** 基準にする差し替え（すでに採用した値）。基準・候補のすべてに重ねる */
  base?: Record<string, string>
  /** 候補だけに重ねる差し替え（基準には重ねない）。いくつかの変更を「同時に入れる」ものを、今の既定と比べるときに使う */
  with?: Record<string, string>
  rounds: number
  boot: number
  tag: string
}

function parseArgs(argv: string[]): Args {
  const a: Args = { params: [], scale: 'tune', primary: 'arm_bias', ns: 'tune', confirm: false, final: false, force: false, rounds: 1, boot: 300, tag: '' }
  let cur: { name: string; values: string[]; primary?: string } | undefined
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i]
    const v = () => argv[++i]
    if (k === '--param') { cur = { name: v(), values: [] }; a.params.push(cur) }
    else if (k === '--values') { if (!cur) throw new Error('--values の前に --param が要ります'); cur.values = v().split(',') }
    else if (k === '--scale') a.scale = v() as Args['scale']
    else if (k === '--exercises') a.exercises = v().split(',')
    else if (k === '--primary') { const x = v(); if (cur) cur.primary = x; else a.primary = x }
    else if (k === '--ns') a.ns = v()
    else if (k === '--confirm') { a.confirm = true; a.ns = a.ns === 'tune' ? 'val' : a.ns }
    else if (k === '--final') { a.final = true; a.ns = a.ns === 'tune' ? 'ood' : a.ns }
    else if (k === '--force') a.force = true
    else if (k === '--set') a.set = Object.fromEntries(v().split(',').map(kv => kv.split('=') as [string, string]))
    else if (k === '--base') a.base = Object.fromEntries(v().split(',').map(kv => kv.split('=') as [string, string]))
    else if (k === '--with') a.with = Object.fromEntries(v().split(',').map(kv => kv.split('=') as [string, string]))
    else if (k === '--rounds') a.rounds = Number(v())
    else if (k === '--boot') a.boot = Number(v())
    else if (k === '--tag') a.tag = v()
    else throw new Error(`知らない引数：${k}`)
  }
  return a
}

const SETS_OF_SCALE = { tune: 30, standard: 100 } as const

// ---------------------------------------------------------------------------
// 子プロセスで走らせる（結果は .tune-cache に保存。同じコード・設定なら使い回す）
// ---------------------------------------------------------------------------
const CWD = process.cwd()
const RESULTS = join(CWD, 'bench-results')
const CACHE = process.env.BENCH_CACHE ?? join(RESULTS, '.tune-cache')

/** アプリのコードの内容の短い識別子（テスト・bench の tune 自身を除く src/form の *.ts） */
function codeHash(): string {
  // コメントだけの変更などで、前の結果を使い回したいときに、前の識別子を指定する（コードの意味が変わっていないと分かっているときだけ）
  if (process.env.BENCH_CODE_HASH) return process.env.BENCH_CODE_HASH
  const h = createHash('sha1')
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true }).sort((x, y) => (x.name < y.name ? -1 : 1))) {
      const p = join(dir, e.name)
      if (e.isDirectory()) walk(p)
      else if (e.name.endsWith('.ts') && !e.name.endsWith('.test.ts') && e.name !== 'tune.ts') h.update(p).update(readFileSync(p))
    }
  }
  walk(join(CWD, 'src', 'form'))
  return h.digest('hex').slice(0, 10)
}

type Tuning = Record<string, number | string | boolean>

/**
 * 既定値（src/form/tuning.ts の DEFAULT_TUNING と同じ。src/form/tuning.test.ts が一致を確かめる）。既定と同じ値は「差し替えなし」として扱い、
 * 同じ結果を二度走らせない。
 */
export const DEFAULTS: Tuning = {
  TOP_TOLERANCE: 3, MEDIAN_WINDOW: 3, START_DROP: 10, POST_WAIT_MS: 1000, SPIKE_RESYNC: 4, OUTLIER_STREAK_RESET: 8,
  FILL_MAX_FRAMES: 6, FILL_MAX_MS: 200, OUTLIER_LENGTH_RATIO: 1.15, SPIKE_RATIO: 0.5, MIN_VISIBILITY: 0.5,
  BOTTOM_NEAR_FRAMES: 3, ESTIMATED_PENALTY: 0.5, MIRRORED_FACTOR: 0.7, STABLE_MIN: 0.85, STABLE_MAX: 1.15,
  MIN_CONFIDENCE: 0.6, SAFETY_MAX_ESTIMATED: 0.2, BOTTOM_FIT_MS: 200, TOP_REF: 'max', TOP_TOL_K: 0,
  STABILITY_FOREARM: false, BAR_COUNT: false, BAR_TEMPO_ELBOW: false, HEEL_HOLD_MS: 250, HEEL_Z: 4, HIP_HOLD_MS: 0, HIP_Z: 0, MIRROR_LIVE: false, FALLBACK_COUNT: false,
}

function runBench(ns: string, sets: number, rawTuning: Tuning | undefined, exercises?: string[]): string {
  const diff = rawTuning ? Object.entries(rawTuning).filter(([k, v]) => DEFAULTS[k] !== v) : []
  const tuning: Tuning | undefined = diff.length ? Object.fromEntries(diff.sort(([a], [b]) => (a < b ? -1 : 1))) : undefined
  mkdirSync(CACHE, { recursive: true })
  const key = createHash('sha1').update(JSON.stringify([codeHash(), ns, sets, tuning ?? null, exercises ?? null])).digest('hex').slice(0, 12)
  const stem = `run-${key}`
  const rows = join(CACHE, `${stem}.rows.json`)
  if (existsSync(rows)) return rows
  const env = {
    ...process.env, BENCH_SCALE: 'standard', BENCH_NS: ns, BENCH_SETS: String(sets), BENCH_NOBASE: '1', BENCH_OUT: relative(RESULTS, join(CACHE, stem)),
    BENCH_TAG: '', BENCH_TUNING: tuning ? JSON.stringify(tuning) : '',
    ...(process.env.BENCH_SHA ? {} : { BENCH_SHA: 'tune' }),
  }
  const t0 = Date.now()
  const filters = exercises ? exercises.map(e => `${e}.bench-run`) : []
  const r = spawnSync('npx', ['vitest', 'run', '--config', 'vitest.bench.config.ts', ...filters], { cwd: CWD, env, stdio: 'ignore' })
  if (r.status !== 0 && !existsSync(rows)) throw new Error(`ベンチが失敗しました（${JSON.stringify(tuning)}）`)
  console.log(`[tune] ${ns} ${JSON.stringify(tuning ?? {})}  ${Math.round((Date.now() - t0) / 1000)} 秒`)
  return rows
}

// ---------------------------------------------------------------------------
// 結果の読み込みと、セットごとの集計ベクトル
// ---------------------------------------------------------------------------
interface SetInfo { ex: string; cell: number; set: number; seed: number }
interface Loaded {
  meta: { faultCodes: Record<string, string[]>; safetyCodes: string[] }
  sets: Record<string, unknown>[]
  repCols: string[]
  reps: (number | string | null)[][]
}

const load = (p: string): Loaded => JSON.parse(readFileSync(p, 'utf8')) as Loaded

const ARM5 = ['curl', 'ohp', 'lateral', 'pulldown', 'ohext']
const TEMPO4 = ['curl', 'lateral', 'ohext', 'pulldown']
const LEG3 = ['squat', 'rdl', 'bss']
const ALL_EX = ['squat', 'bench', 'curl', 'rdl', 'ohp', 'lateral', 'pulldown', 'ohext', 'bss']

const BASE_SLOTS = [
  'sets', 'ok', 'nApp', 'nTrue', 'matched', 'repsAll', 'repsUse', 'repsAng', 'sumCB', 'sumAbsCB', 'sumCA', 'sumAbsCA',
  'repsTempo', 'absEcc', 'absCon', 'sumEcc', 'sumCon', 'repsTime', 'sumAbsDt', 'sumDt',
  // 真横の良い条件（φ<10°・30fps・平滑化あり・隠れなし）だけ
  'g_sets', 'g_ok', 'g_repsAng', 'g_sumCA', 'g_sumAbsCA', 'g_repsTempo', 'g_sumEcc', 'g_sumCon', 'g_absEcc', 'g_absCon', 'g_repsAll', 'g_repsUse',
  // 隠れのあるセット（プレート・体・ラック）だけ
  'o_sets', 'o_ok',
  // φ 0〜10 のセットだけ
  'p_repsAng', 'p_sumCB', 'p_sumAbsCB', 'p_repsTime', 'p_sumDt',
] as const
const FAULT_SLOTS = ['jN', 'dN', 'jM', 'dM', 'jC', 'dC', 'aC'] as const

class Layout {
  readonly index = new Map<string, number>()
  constructor(codes: Record<string, string[]>) {
    for (const s of BASE_SLOTS) this.add(s)
    for (const ex of Object.keys(codes)) for (const c of codes[ex]) for (const f of FAULT_SLOTS) this.add(`f:${ex}:${c}:${f}`)
  }
  private add(k: string) { this.index.set(k, this.index.size) }
  get size() { return this.index.size }
  at(k: string): number {
    const i = this.index.get(k)
    if (i === undefined) throw new Error(`スロットがありません：${k}`)
    return i
  }
}

interface Vectors {
  info: SetInfo[]
  vec: Float64Array[]
  layout: Layout
  strata: { ex: string; cell: number }[]
  /** 各セットの層（ex × cell）の番号 */
  stratumOf: number[]
}

function buildVectors(L: Loaded): Vectors {
  const layout = new Layout(L.meta.faultCodes)
  const col = (n: string) => L.repCols.indexOf(n)
  const C = { si: col('si'), a: col('a'), b: col('b'), c: col('c'), tt: col('tt'), ta: col('ta'), eB: col('eB'), cB: col('cB'), ea: col('ea'), ca: col('ca'), use: col('use'), lv: col('lv'), dt: col('dt'), jd: col('jd') }
  const vec = L.sets.map(() => new Float64Array(layout.size))
  const num = (v: unknown): number => (typeof v === 'number' ? v : NaN)
  const info: SetInfo[] = L.sets.map(s => ({ ex: s.ex as string, cell: s.cell as number, set: s.set as number, seed: s.seed as number }))
  const good = L.sets.map(s => s.phiBand === '0-10' && s.fps === 30 && s.smoothing !== 'none' && s.occluded === 0)
  const p010 = L.sets.map(s => s.phiBand === '0-10')
  L.sets.forEach((s, i) => {
    const v = vec[i]
    v[layout.at('sets')] = 1
    v[layout.at('ok')] = s.ok as number
    v[layout.at('nApp')] = s.nApp as number
    v[layout.at('nTrue')] = s.nTrue as number
    v[layout.at('matched')] = s.matched as number
    if (good[i]) { v[layout.at('g_sets')] = 1; v[layout.at('g_ok')] = s.ok as number }
    if (s.occluded === 1) { v[layout.at('o_sets')] = 1; v[layout.at('o_ok')] = s.ok as number }
    // 真のレップすべて（アプリが数えられなかったものも含む）の「はっきり」の数。truthLv は code 順に「なし,軽い,境目,はっきり」を ';' で連結
    const ex = s.ex as string
    const tl = String(s.truthLv ?? '').split(';')
    L.meta.faultCodes[ex].forEach((code, ci) => {
      v[layout.at(`f:${ex}:${code}:aC`)] += Number(tl[ci]?.split(',')[3] ?? 0) || 0
    })
  })
  const codesOf = (ex: string) => L.meta.faultCodes[ex]
  for (const r of L.reps) {
    const i = r[C.si] as number
    const v = vec[i]
    const ex = info[i].ex
    const [a, b, c] = [num(r[C.a]), num(r[C.b]), num(r[C.c])]
    v[layout.at('repsAll')]++
    if (good[i]) v[layout.at('g_repsAll')]++
    if (r[C.use] === 1) { v[layout.at('repsUse')]++; if (good[i]) v[layout.at('g_repsUse')]++ }
    if (Number.isFinite(a) && Number.isFinite(b) && Number.isFinite(c)) {
      v[layout.at('repsAng')]++
      v[layout.at('sumCB')] += c - b
      v[layout.at('sumAbsCB')] += Math.abs(c - b)
      v[layout.at('sumCA')] += c - a
      v[layout.at('sumAbsCA')] += Math.abs(c - a)
      if (good[i]) { v[layout.at('g_repsAng')]++; v[layout.at('g_sumCA')] += c - a; v[layout.at('g_sumAbsCA')] += Math.abs(c - a) }
      if (p010[i]) { v[layout.at('p_repsAng')]++; v[layout.at('p_sumCB')] += c - b; v[layout.at('p_sumAbsCB')] += Math.abs(c - b) }
    }
    const [eB, cB, ea, ca] = [num(r[C.eB]), num(r[C.cB]), num(r[C.ea]), num(r[C.ca])]
    const ta = num(r[C.ta])
    const tt = num(r[C.tt])
    if (eB > 0 && cB > 0 && Number.isFinite(ta) && ea > 0 && ca > 0) {
      const re = ea / eB
      const rc = ca / cB
      v[layout.at('repsTempo')]++
      v[layout.at('sumEcc')] += re
      v[layout.at('sumCon')] += rc
      v[layout.at('absEcc')] += Math.min(3, Math.abs(re - 1))
      v[layout.at('absCon')] += Math.min(3, Math.abs(rc - 1))
      if (good[i]) {
        v[layout.at('g_repsTempo')]++; v[layout.at('g_sumEcc')] += re; v[layout.at('g_sumCon')] += rc
        v[layout.at('g_absEcc')] += Math.min(3, Math.abs(re - 1)); v[layout.at('g_absCon')] += Math.min(3, Math.abs(rc - 1))
      }
    }
    if (Number.isFinite(ta) && Number.isFinite(tt)) {
      v[layout.at('repsTime')]++
      v[layout.at('sumAbsDt')] += Math.abs(1000 * (ta - tt))
      v[layout.at('sumDt')] += 1000 * (ta - tt)
      if (p010[i]) { v[layout.at('p_repsTime')]++; v[layout.at('p_sumDt')] += 1000 * (ta - tt) }
    }
    const lv = String(r[C.lv])
    const dt = String(r[C.dt])
    const jd = String(r[C.jd])
    codesOf(ex).forEach((code, ci) => {
      const l = Number(lv[ci])
      if (jd[ci] !== '1') return
      const d = dt[ci] === '1' ? 1 : 0
      if (l === 0) { v[layout.at(`f:${ex}:${code}:jN`)]++; v[layout.at(`f:${ex}:${code}:dN`)] += d }
      else if (l === 1) { v[layout.at(`f:${ex}:${code}:jM`)]++; v[layout.at(`f:${ex}:${code}:dM`)] += d }
      else if (l === 3) { v[layout.at(`f:${ex}:${code}:jC`)]++; v[layout.at(`f:${ex}:${code}:dC`)] += d }
    })
  }
  const strata: { ex: string; cell: number }[] = []
  const sIdx = new Map<string, number>()
  const stratumOf = info.map(inf => {
    const k = `${inf.ex}:${inf.cell}`
    if (!sIdx.has(k)) { sIdx.set(k, strata.length); strata.push({ ex: inf.ex, cell: inf.cell }) }
    return sIdx.get(k) as number
  })
  return { info, vec, layout, strata, stratumOf }
}

// ---------------------------------------------------------------------------
// 指標（層ごとの合計から出す）
// ---------------------------------------------------------------------------
type Scalars = Record<string, number>
const div = (a: number, b: number): number => (b > 0 ? a / b : NaN)

/** 指標ごとの「良い向き」：low＝小さいほど良い、high＝大きいほど良い、one＝1 に近いほど良い */
const DIRECTION: Record<string, 'low' | 'high' | 'one'> = {}
const dir = (k: string, d: 'low' | 'high' | 'one') => { DIRECTION[k] = d }

function scalarsOf(layout: Layout, strata: { ex: string; cell: number }[], S: Float64Array[], codes: Record<string, string[]>): Scalars {
  const out: Scalars = {}
  const sum = (pred: (st: { ex: string; cell: number }) => boolean): Float64Array => {
    const t = new Float64Array(layout.size)
    strata.forEach((st, i) => { if (pred(st)) for (let k = 0; k < t.length; k++) t[k] += S[i][k] })
    return t
  }
  const g = (t: Float64Array, k: string) => t[layout.at(k)]
  const byEx: Record<string, Float64Array> = {}
  const baseEx: Record<string, Float64Array> = {}
  for (const ex of ALL_EX) { byEx[ex] = sum(s => s.ex === ex); baseEx[ex] = sum(s => s.ex === ex && s.cell === 0) }
  const allT = sum(() => true)
  const baseAll = sum(s => s.cell === 0)
  // 回数
  const count = (pre: string, t: Float64Array, okK: string, setsK: string) => { out[`count.${pre}`] = div(g(t, okK), g(t, setsK)); dir(`count.${pre}`, 'high') }
  count('all', allT, 'ok', 'sets')
  count('base.all', baseAll, 'ok', 'sets')
  const goodAll = sum(() => true)
  count('good.all', goodAll, 'g_ok', 'g_sets')
  for (const ex of ALL_EX) {
    count(ex, byEx[ex], 'ok', 'sets'); count(`base.${ex}`, baseEx[ex], 'ok', 'sets'); count(`good.${ex}`, byEx[ex], 'g_ok', 'g_sets')
  }
  // 角度
  const angle = (pre: string, t: Float64Array, n: string, ca: string, aca: string) => {
    out[`mae_ca.${pre}`] = div(g(t, aca), g(t, n)); dir(`mae_ca.${pre}`, 'low')
    out[`bias_ca.${pre}`] = div(g(t, ca), g(t, n))
  }
  angle('all', allT, 'repsAng', 'sumCA', 'sumAbsCA')
  for (const ex of ALL_EX) {
    angle(ex, byEx[ex], 'repsAng', 'sumCA', 'sumAbsCA')
    angle(`good.${ex}`, byEx[ex], 'g_repsAng', 'g_sumCA', 'g_sumAbsCA')
    angle(`base.${ex}`, baseEx[ex], 'repsAng', 'sumCA', 'sumAbsCA')
    out[`mae_cb.${ex}`] = div(g(byEx[ex], 'sumAbsCB'), g(byEx[ex], 'repsAng')); dir(`mae_cb.${ex}`, 'low')
    // 推定の偏り（φ 0〜10）
    out[`bias_cb010.${ex}`] = div(g(byEx[ex], 'p_sumCB'), g(byEx[ex], 'p_repsAng'))
    out[`abs_bias_cb010.${ex}`] = Math.abs(out[`bias_cb010.${ex}`]); dir(`abs_bias_cb010.${ex}`, 'low')
    out[`dt010.${ex}`] = div(g(byEx[ex], 'p_sumDt'), g(byEx[ex], 'p_repsTime'))
  }
  out['arm_bias'] = mean(ARM5.map(ex => out[`abs_bias_cb010.${ex}`])); dir('arm_bias', 'low')
  // テンポ
  for (const ex of ALL_EX) {
    const t = byEx[ex]
    out[`tempo_ecc.${ex}`] = div(g(t, 'sumEcc'), g(t, 'repsTempo'))
    out[`tempo_con.${ex}`] = div(g(t, 'sumCon'), g(t, 'repsTempo'))
    out[`tempo_abs.${ex}`] = div(g(t, 'absEcc') + g(t, 'absCon'), 2 * g(t, 'repsTempo')); dir(`tempo_abs.${ex}`, 'low')
    out[`good.tempo_ecc.${ex}`] = div(g(t, 'g_sumEcc'), g(t, 'g_repsTempo'))
    out[`good.tempo_con.${ex}`] = div(g(t, 'g_sumCon'), g(t, 'g_repsTempo'))
    out[`good.tempo_abs.${ex}`] = div(g(t, 'g_absEcc') + g(t, 'g_absCon'), 2 * g(t, 'g_repsTempo')); dir(`good.tempo_abs.${ex}`, 'low')
    out[`absdt.${ex}`] = div(g(t, 'sumAbsDt'), g(t, 'repsTime')); dir(`absdt.${ex}`, 'low')
  }
  out['tempo'] = mean(TEMPO4.map(ex => out[`tempo_abs.${ex}`])); dir('tempo', 'low')
  // カバー率
  out['cover.all'] = div(g(allT, 'repsUse'), g(allT, 'repsAll'))
  out['cover.base.all'] = div(g(baseAll, 'repsUse'), g(baseAll, 'repsAll'))
  out['cover.good.all'] = div(g(allT, 'g_repsUse'), g(allT, 'g_repsAll'))
  for (const ex of ALL_EX) {
    out[`cover.${ex}`] = div(g(byEx[ex], 'repsUse'), g(byEx[ex], 'repsAll'))
    out[`cover.good.${ex}`] = div(g(byEx[ex], 'g_repsUse'), g(byEx[ex], 'g_repsAll'))
  }
  // 崩れ
  for (const ex of Object.keys(codes)) {
    for (const code of codes[ex]) {
      const f = (s: string) => g(byEx[ex], `f:${ex}:${code}:${s}`)
      out[`fp.${ex}.${code}`] = div(f('dN'), f('jN')); dir(`fp.${ex}.${code}`, 'low')
      out[`fpm.${ex}.${code}`] = div(f('dN') + f('dM'), f('jN') + f('jM')); dir(`fpm.${ex}.${code}`, 'low')
      out[`rec.${ex}.${code}`] = div(f('dC'), f('jC')); dir(`rec.${ex}.${code}`, 'high')
      out[`miss.${ex}.${code}`] = f('jC') - f('dC'); dir(`miss.${ex}.${code}`, 'low')
      out[`n_clear.${ex}.${code}`] = f('jC')
      // 真のレップすべての「はっきり」（アプリが数え損ねたレップも含む）から、検出したはっきりを引く。数えられるレップが増減しても分母は変わらない（安全 S の判定はこちら）
      out[`missall.${ex}.${code}`] = f('aC') - f('dC'); dir(`missall.${ex}.${code}`, 'low')
    }
  }
  // 目的関数（層＝種目 × セルの値を、セルごとにそろえて、悪い側 10% の平均）
  const cells = [...new Set(strata.map(s => s.cell))].sort((x, y) => x - y)
  const cellVal = (fn: (cellS: Record<string, Float64Array>) => number): number[] =>
    cells.map(cell => {
      const per: Record<string, Float64Array> = {}
      for (const ex of ALL_EX) per[ex] = sum(s => s.ex === ex && s.cell === cell)
      return fn(per)
    })
  const worst = (xs: number[], d: 'low' | 'high'): number => {
    const v = xs.filter(Number.isFinite).sort((a, b) => (d === 'low' ? b - a : a - b))
    const n = Math.max(1, Math.ceil(v.length * 0.1))
    return mean(v.slice(0, n))
  }
  const armBiasCell = cellVal(per => mean(ARM5.map(ex => Math.abs(div(g(per[ex], 'sumCB'), g(per[ex], 'repsAng'))))))
  out['obj.arm_bias'] = worst(armBiasCell, 'low'); dir('obj.arm_bias', 'low')
  const armMaeCell = cellVal(per => mean(ARM5.map(ex => div(g(per[ex], 'sumAbsCB'), g(per[ex], 'repsAng')))))
  out['obj.arm_mae'] = worst(armMaeCell, 'low'); dir('obj.arm_mae', 'low')
  const tempoCell = cellVal(per => mean(TEMPO4.map(ex => div(g(per[ex], 'absEcc') + g(per[ex], 'absCon'), 2 * g(per[ex], 'repsTempo')))))
  out['obj.tempo'] = worst(tempoCell, 'low'); dir('obj.tempo', 'low')
  const maeCaCell = cellVal(per => mean(ALL_EX.map(ex => div(g(per[ex], 'sumAbsCA'), g(per[ex], 'repsAng')))))
  out['obj.mae_ca'] = worst(maeCaCell, 'low'); dir('obj.mae_ca', 'low')
  const countCell = cellVal(per => mean(ALL_EX.map(ex => div(g(per[ex], 'ok'), g(per[ex], 'sets')))))
  out['obj.count'] = worst(countCell, 'high'); dir('obj.count', 'high')
  // 後半：bench・pulldown の回数と判定の対象の割合（セルごとにそろえて、悪い側 10% の平均）
  const BP = ['bench', 'pulldown']
  out['obj.count_bp'] = worst(cellVal(per => mean(BP.map(ex => div(g(per[ex], 'ok'), g(per[ex], 'sets'))))), 'high'); dir('obj.count_bp', 'high')
  out['obj.cover_bp'] = worst(cellVal(per => mean(BP.map(ex => div(g(per[ex], 'repsUse'), g(per[ex], 'repsAll'))))), 'high'); dir('obj.cover_bp', 'high')
  // 隠れのあるセット：セット一致率（rdl・ohp）
  for (const ex of ALL_EX) { out[`count_occ.${ex}`] = div(g(byEx[ex], 'o_ok'), g(byEx[ex], 'o_sets')); dir(`count_occ.${ex}`, 'high') }
  out['obj.count_occ'] = mean(['rdl', 'ohp'].map(ex => out[`count_occ.${ex}`])); dir('obj.count_occ', 'high')
  out['count_occ.all'] = div(g(allT, 'o_ok'), g(allT, 'o_sets')); dir('count_occ.all', 'high')
  // heel-lift・hip-rise：なしでの誤検出率（低いほど良い）
  out['obj.heel_fp'] = out['fp.squat.heel-lift']; dir('obj.heel_fp', 'low')
  out['obj.hip_fp'] = out['fp.bench.hip-rise']; dir('obj.hip_fp', 'low')
  // 主指標の別名（--primary）：obj.<名前>
  out['obj.leg_mae'] = worst(cellVal(per => mean(LEG3.map(ex => div(g(per[ex], 'sumAbsCA'), g(per[ex], 'repsAng'))))), 'low'); dir('obj.leg_mae', 'low')
  return out
}

function mean(xs: number[]): number {
  const v = xs.filter(Number.isFinite)
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : NaN
}

function mulberry(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

interface Compared {
  base: Scalars
  cand: Scalars
  /** 差（候補 − 基準）の 95% 区間 */
  ci: Record<string, [number, number]>
}

/** セット単位（層の中で重みなし復元抽出）のブートストラップで、差の 95% 区間を出す。基準と候補は同じ抽出を使う（対応のある比較） */
function compare(A: Vectors, B: Vectors, codes: Record<string, string[]>, boot: number): Compared {
  if (A.info.length !== B.info.length || A.info.some((x, i) => x.seed !== B.info[i].seed)) throw new Error('基準と候補でセットの並びが違います')
  const K = A.layout.size
  const nS = A.strata.length
  const members: number[][] = Array.from({ length: nS }, () => [])
  A.stratumOf.forEach((s, i) => members[s].push(i))
  const total = (V: Vectors, pick: (s: number) => number[]): Float64Array[] => {
    const S = Array.from({ length: nS }, () => new Float64Array(K))
    for (let s = 0; s < nS; s++) for (const i of pick(s)) { const v = V.vec[i]; const t = S[s]; for (let k = 0; k < K; k++) t[k] += v[k] }
    return S
  }
  const base = scalarsOf(A.layout, A.strata, total(A, s => members[s]), codes)
  const cand = scalarsOf(B.layout, B.strata, total(B, s => members[s]), codes)
  const keys = Object.keys(base)
  const deltas: Record<string, number[]> = Object.fromEntries(keys.map(k => [k, []]))
  const rnd = mulberry(20260101)
  for (let b = 0; b < boot; b++) {
    const draw = members.map(m => m.map(() => m[Math.floor(rnd() * m.length)]))
    const sa = scalarsOf(A.layout, A.strata, total(A, s => draw[s]), codes)
    const sb = scalarsOf(B.layout, B.strata, total(B, s => draw[s]), codes)
    for (const k of keys) deltas[k].push(sb[k] - sa[k])
  }
  const ci: Record<string, [number, number]> = {}
  for (const k of keys) {
    const v = deltas[k].filter(Number.isFinite).sort((x, y) => x - y)
    ci[k] = v.length >= 20 ? [v[Math.floor(v.length * 0.025)], v[Math.min(v.length - 1, Math.floor(v.length * 0.975))]] : [NaN, NaN]
  }
  return { base, cand, ci }
}

// ---------------------------------------------------------------------------
// 採用の基準（仕様 1 章）。すべて【設計値・暫定】
// ---------------------------------------------------------------------------
interface Verdict {
  /** T：主指標が改善（95% 区間が改善側に収まる） */
  T: boolean
  /** B：基準セル（セル 0 と真横の良い条件）で悪化しない */
  B: boolean
  /** S：安全の見逃し（はっきり）が増えない、なし・軽いの誤検出率の増加 ≤ 2 ポイント */
  S: boolean
  /** 破った理由 */
  why: string[]
  /** 点推定だけが許容幅を超えたもの（除外はしない。人が見る） */
  warn: string[]
  /** C：カバー率の変化（報告のみ。基準セルで 5 ポイント以上下がるときは人が判断する） */
  coverDelta: { all: number; base: number; good: number }
  coverFlag: boolean
}

/** 許容幅 δ（ood）：悪化の 95% 区間の上限がこれ未満なら「悪化しない」。MAE +0.5°、セット一致率 −1 ポイント、テンポの比 ±0.03（仕様 1 章。設計値・暫定） */
const DELTA: Record<string, number> = {
  'obj.arm_bias': 0.5, 'obj.arm_mae': 0.5, 'obj.mae_ca': 0.5, 'obj.leg_mae': 0.5, 'obj.tempo': 0.03, 'obj.count': 0.01,
  'obj.count_bp': 0.01, 'obj.cover_bp': 0.01, 'obj.count_occ': 0.01, 'obj.heel_fp': 0.01, 'obj.hip_fp': 0.01,
}

/** mode が ood のとき、T は「悪化しない（O）」の判定になる */
function judge(cmp: Compared, primary: string, safetyCodes: string[], codes: Record<string, string[]>, mode: 'tune' | 'val' | 'ood' = 'tune'): Verdict {
  const why: string[] = []
  const key = primary.startsWith('obj.') ? primary : `obj.${primary}`
  const d = cmp.cand[key] - cmp.base[key]
  const ci = cmp.ci[key]
  let T: boolean
  if (mode === 'ood') {
    const delta = DELTA[key] ?? 0.5
    T = Number.isFinite(d) && (DIRECTION[key] === 'high' ? -ci[0] < delta : ci[1] < delta)
    if (!T) why.push(`O：${key} 差 ${fmt(d)} 区間 ${fmt(ci[0])}〜${fmt(ci[1])}（許容幅 ${delta}）`)
  } else {
    const better = DIRECTION[key] === 'high' ? ci[0] > 0 : ci[1] < 0
    T = Number.isFinite(d) && better
    if (!T) why.push(`T：${key} 差 ${fmt(d)} 区間 ${fmt(ci[0])}〜${fmt(ci[1])}`)
  }
  // B：基準セルで悪化しない。点推定が許容幅を超え、かつ差の 95% 区間が 0 をまたがない（標本が小さい指標を、ゆらぎだけで落とさない）ときに悪化とみなす。
  // 点推定だけが許容幅を超えたものは warn に書く（人が見る）
  let B = true
  const warn: string[] = []
  const worse = (k: string, tol: number, sign: 1 | -1 = 1) => {
    const dd = cmp.cand[k] - cmp.base[k]
    if (!(Number.isFinite(dd) && sign * dd > tol)) return
    const c = cmp.ci[k]
    const credible = Number.isFinite(c[0]) && (sign === 1 ? c[0] > 0 : c[1] < 0)
    if (credible) { B = false; why.push(`B：${k} ${fmt(cmp.base[k])}→${fmt(cmp.cand[k])}`) }
    else warn.push(`B(点推定のみ)：${k} ${fmt(cmp.base[k])}→${fmt(cmp.cand[k])}`)
  }
  worse('count.base.all', 0.01, -1)
  worse('count.good.all', 0.01, -1)
  for (const ex of ALL_EX) {
    worse(`mae_ca.good.${ex}`, 0.3)
    worse(`mae_ca.base.${ex}`, 0.5)
    worse(`good.tempo_abs.${ex}`, 0.02)
  }
  // 誤検出率（全体のなしでの誤検出率。1 ポイントを超えて増えない）
  for (const ex of Object.keys(codes)) for (const code of codes[ex]) {
    if (safetyCodes.includes(code)) continue
    worse(`fp.${ex}.${code}`, 0.01)
  }
  // S
  let S = true
  for (const ex of Object.keys(codes)) for (const code of codes[ex]) {
    if (!safetyCodes.includes(code)) continue
    const m0 = cmp.base[`missall.${ex}.${code}`]
    const m1 = cmp.cand[`missall.${ex}.${code}`]
    if (m1 > m0) { S = false; why.push(`S：${ex}.${code} はっきりの見逃し（数え損ねたレップ・判定の対象外も数える） ${m0}→${m1}`) }
    const f0 = cmp.base[`fpm.${ex}.${code}`]
    const f1 = cmp.cand[`fpm.${ex}.${code}`]
    if (Number.isFinite(f1 - f0) && f1 - f0 > 0.02) { S = false; why.push(`S：${ex}.${code} 誤検出率 ${fmt(f0)}→${fmt(f1)}`) }
  }
  const cd = (k: string) => cmp.cand[k] - cmp.base[k]
  const coverDelta = { all: cd('cover.all'), base: cd('cover.base.all'), good: cd('cover.good.all') }
  const coverFlag = coverDelta.base < -0.05 || coverDelta.good < -0.05
  return { T, B, S, why, warn, coverDelta, coverFlag }
}

const fmt = (v: number, d = 3): string => (Number.isFinite(v) ? v.toFixed(d) : '-')

// ---------------------------------------------------------------------------
// 台帳
// ---------------------------------------------------------------------------
interface LedgerEntry { kind: 'baseline' | 'tune' | 'val' | 'ood'; ns: string; values: Tuning; params: string[]; date: string; code: string; forced?: boolean }
const LEDGER = process.env.BENCH_LEDGER ?? join(RESULTS, 'ledger.json')
const readLedger = (): LedgerEntry[] => (existsSync(LEDGER) ? (JSON.parse(readFileSync(LEDGER, 'utf8')) as LedgerEntry[]) : [])
const writeLedger = (l: LedgerEntry[]) => { mkdirSync(join(LEDGER, '..'), { recursive: true }); writeFileSync(LEDGER, JSON.stringify(l, null, 1)) }
const sameValues = (a: Tuning, b: Tuning) => JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort())

function logLedger(e: LedgerEntry): void {
  const l = readLedger()
  l.push(e)
  writeLedger(l)
}

/** val・ood を見る前の確認：同じ組を 2 回見ない・1 回に動かすのは 3 つまで・ood のあとは新しい名前空間 */
function guardConfirm(kind: 'val' | 'ood', ns: string, values: Tuning, force: boolean): boolean {
  const l = readLedger()
  const n = Object.keys(values).length
  if (n > 3) throw new Error(`1 回に動かす param は 3 つまでです（今 ${n} 個）`)
  const dup = l.find(e => e.kind === kind && e.ns === ns && sameValues(e.values, values))
  if (dup && !force) throw new Error(`この組はすでに ${ns} で見ています（${dup.date}）。--force で上書きできます（台帳に残ります）`)
  if (kind === 'ood') {
    const lastOod = [...l.keys()].reverse().find(i => l[i].kind === 'ood' && l[i].ns === ns)
    if (lastOod !== undefined && l.slice(lastOod + 1).some(e => e.kind === 'tune') && !force) {
      throw new Error(`${ns} を見たあとに tune に戻っています。次の ood は新しい名前空間（--ns ood2 …）にしてください`)
    }
  }
  return !!dup
}

// ---------------------------------------------------------------------------
// 実行
// ---------------------------------------------------------------------------
function parseValue(s: string): number | string | boolean {
  if (s === 'true') return true
  if (s === 'false') return false
  const n = Number(s)
  return Number.isFinite(n) && s.trim() !== '' ? n : s
}

/** --base で渡された、すでに採用した差し替え */
function baseOf(args: Args): Tuning {
  return Object.fromEntries(Object.entries(args.base ?? {}).map(([k, v]) => [k, parseValue(v)]))
}

function today(): string {
  return new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' })
}

interface Row { value: string; tuning: Tuning; verdict: Verdict; d: number; ci: [number, number]; obj: number; cmp: Compared }

function table(rows: Row[], primary: string): string[] {
  const key = primary.startsWith('obj.') ? primary : `obj.${primary}`
  const out = [`| 値 | ${key} | 差 | 95%区間 | T | B | S | カバー率の差（全体／基準セル／良い条件） | 採用候補 |`, '| --- | --- | --- | --- | --- | --- | --- | --- | --- |']
  for (const r of rows) {
    const v = r.verdict
    out.push(`| ${r.value} | ${fmt(r.obj)} | ${fmt(r.d)} | ${fmt(r.ci[0])}〜${fmt(r.ci[1])} | ${v.T ? '○' : '×'} | ${v.B ? '○' : '×'} | ${v.S ? '○' : '×'} | ${fmt(100 * v.coverDelta.all, 1)}／${fmt(100 * v.coverDelta.base, 1)}／${fmt(100 * v.coverDelta.good, 1)} pt${v.coverFlag ? ' 要判断' : ''} | ${v.T && v.B && v.S ? '○' : '×'} |`)
  }
  return out
}

function main(): void {
  const args = parseArgs(process.argv.slice(2))
  const sets = SETS_OF_SCALE[args.scale]
  const code = codeHash()
  const sha = process.env.BENCH_SHA ?? 'tune'
  mkdirSync(RESULTS, { recursive: true })
  const stemOf = (name: string) => join(RESULTS, `tune-${name}-${today()}-${sha}`)

  if (args.confirm || args.final) {
    // val・ood：最終の 1 組を、基準（既定）と並べて 1 回だけ見る
    const values: Tuning = Object.fromEntries(Object.entries(args.set ?? {}).map(([k, v]) => [k, parseValue(v)]))
    if (Object.keys(values).length === 0) throw new Error('--set A=1,B=x で最終の組を指定してください')
    const kind = args.final ? 'ood' : 'val'
    const forced = guardConfirm(kind, args.ns, values, args.force)
    const baseRows = runBench(args.ns, sets, undefined, args.exercises)
    const candRows = runBench(args.ns, sets, { ...baseOf(args), ...values }, args.exercises)
    logLedger({ kind: 'baseline', ns: args.ns, values: {}, params: [], date: new Date().toISOString(), code })
    logLedger({ kind, ns: args.ns, values, params: Object.keys(values).sort(), date: new Date().toISOString(), code, ...(forced ? { forced: true } : {}) })
    const LA = load(baseRows)
    const LB = load(candRows)
    const cmp = compare(buildVectors(LA), buildVectors(LB), LA.meta.faultCodes, args.boot)
    const v = judge(cmp, args.primary, LA.meta.safetyCodes, LA.meta.faultCodes, args.final ? 'ood' : 'val')
    const name = `${kind}-${Object.keys(values).join('+')}`
    const md = reportMd(`${kind}（${args.ns}）：${JSON.stringify(values)}`, cmp, v, args.primary, kind === 'ood')
    writeFileSync(`${stemOf(name)}.md`, md)
    writeFileSync(`${stemOf(name)}.json`, JSON.stringify({ kind, ns: args.ns, values, verdict: v, base: cmp.base, cand: cmp.cand, ci: cmp.ci }, null, 1))
    console.log(md)
    return
  }

  // 座標探索
  const baseRows = runBench(args.ns, sets, baseOf(args), args.exercises)
  logLedger({ kind: 'baseline', ns: args.ns, values: baseOf(args), params: [], date: new Date().toISOString(), code })
  const LA = load(baseRows)
  const A = buildVectors(LA)
  const fixed: Tuning = { ...baseOf(args), ...Object.fromEntries(Object.entries(args.with ?? {}).map(([k, v]) => [k, parseValue(v)])) }
  const md: string[] = [`# tune（${args.ns}・1 セル ${sets} セット・主指標 ${args.primary}）`, '', `コード ${code}／${today()}／param：${args.params.map(p => p.name).join('・')}`, '']
  const jsonOut: unknown[] = []
  for (let round = 1; round <= args.rounds; round++) {
    for (const p of args.params) {
      const rows: Row[] = []
      const values = p.values.map(parseValue)
      const baseTuning = { ...fixed }
      for (let vi = 0; vi < values.length; vi++) {
        const tuning: Tuning = { ...fixed, [p.name]: values[vi] }
        const file = runBench(args.ns, sets, tuning, args.exercises)
        const B = buildVectors(load(file))
        const cmp = compare(A, B, LA.meta.faultCodes, args.boot)
        const prim = p.primary ?? args.primary
        const v = judge(cmp, prim, LA.meta.safetyCodes, LA.meta.faultCodes)
        const key = prim.startsWith('obj.') ? prim : `obj.${prim}`
        rows.push({ value: String(values[vi]), tuning, verdict: v, d: cmp.cand[key] - cmp.base[key], ci: cmp.ci[key], obj: cmp.cand[key], cmp })
        logLedger({ kind: 'tune', ns: args.ns, values: tuning, params: Object.keys(tuning).sort(), date: new Date().toISOString(), code })
      }
      // 最良：T・B・S を満たす候補のうち、目的関数が最良のもの（満たすものが無ければ「今の値のまま」）
      const prim = p.primary ?? args.primary
      const key = prim.startsWith('obj.') ? prim : `obj.${prim}`
      const good = rows.filter(r => r.verdict.T && r.verdict.B && r.verdict.S)
      const sign = DIRECTION[key] === 'high' ? -1 : 1
      good.sort((x, y) => sign * (x.obj - y.obj))
      const best = good[0]
      // 平らさ：最良の値の両隣でも、改善の 50% 以上が保たれているか
      let flat = ''
      if (best && values.every(v => typeof v === 'number')) {
        const i = rows.indexOf(best)
        const gain = -sign * (best.obj - rows[0].cmp.base[key])
        const nb = [rows[i - 1], rows[i + 1]].filter(Boolean)
        const ok = nb.every(r => -sign * (r.obj - r.cmp.base[key]) >= 0.5 * gain)
        flat = ok ? '平ら（両隣でも改善の 50% 以上が残る）' : '**とがった最適値（両隣で改善の 50% を割る）。採らない**'
      }
      md.push(`## ${round} 周目：${p.name}（主指標 ${p.primary ?? args.primary}／固定済み：${JSON.stringify(baseTuning)}）`, '', ...table(rows, p.primary ?? args.primary), '')
      md.push(best ? `最良：${p.name} = ${best.value}（${flat}）` : '採用できる値なし（今の値のまま）', '')
      jsonOut.push({ round, param: p.name, fixed: baseTuning, rows: rows.map(r => ({ value: r.value, obj: r.obj, d: r.d, ci: r.ci, verdict: r.verdict, scalars: r.cmp.cand, ci_all: r.cmp.ci })), base: rows[0]?.cmp.base, best: best?.value ?? null, flat })
      if (best && !flat.startsWith('**')) fixed[p.name] = parseValue(best.value)
    }
  }
  md.push(`## まとめ`, '', `固定した値：${JSON.stringify(fixed)}`, '')
  const name = args.params.map(p => p.name).join('+')
  const stem = stemOf(args.tag ? `${name}-${args.tag}` : name)
  writeFileSync(`${stem}.md`, md.join('\n'))
  writeFileSync(`${stem}.json`, JSON.stringify({ args, code, fixed, steps: jsonOut }, null, 1))
  console.log(md.join('\n'))
}

function reportMd(title: string, cmp: Compared, v: Verdict, primary: string, isOod: boolean): string {
  const L: string[] = [`# ${title}`, '']
  const key = primary.startsWith('obj.') ? primary : `obj.${primary}`
  L.push(`主指標 ${key}：${fmt(cmp.base[key])} → ${fmt(cmp.cand[key])}（差 ${fmt(cmp.cand[key] - cmp.base[key])}、95%区間 ${fmt(cmp.ci[key][0])}〜${fmt(cmp.ci[key][1])}）`, '')
  L.push(`判定：${isOod ? 'O（分布外で悪化しない）' : 'V（改善）'}：${v.T ? '○' : '×'}／B：${v.B ? '○' : '×'}／S：${v.S ? '○' : '×'}／カバー率の差 全体 ${fmt(100 * v.coverDelta.all, 1)} pt・基準セル ${fmt(100 * v.coverDelta.base, 1)} pt・良い条件 ${fmt(100 * v.coverDelta.good, 1)} pt`, '')
  if (v.why.length) L.push('破った項目：', ...v.why.map(w => `- ${w}`), '')
  if (v.warn.length) L.push('点推定だけが許容幅を超えた項目（除外はしない）：', ...v.warn.map(w => `- ${w}`), '')
  L.push('| 指標 | 基準 | 候補 | 差 | 95%区間 |', '| --- | --- | --- | --- | --- |')
  const show = Object.keys(cmp.base).filter(k => /^(arm_bias|tempo|obj\.|count\.|mae_ca\.[a-z]+$|abs_bias_cb010\.|bias_cb010\.|tempo_ecc\.|tempo_con\.|dt010\.|cover\.|mae_cb\.|miss\.|missall\.)/.test(k))
  for (const k of show) L.push(`| ${k} | ${fmt(cmp.base[k])} | ${fmt(cmp.cand[k])} | ${fmt(cmp.cand[k] - cmp.base[k])} | ${fmt(cmp.ci[k][0])}〜${fmt(cmp.ci[k][1])} |`)
  return L.join('\n')
}

// 直接実行されたときだけ走らせる（テストから DEFAULTS を import できるように）
if (process.argv[1]?.endsWith('tune.ts')) main()

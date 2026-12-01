/**
 * 試験専用：ベンチの結果の保存と、Markdown・JSON の出力。
 * 出力先は bench-results/（.gitignore に入れてある。結果はコミットしない）：
 *   .parts/<runId>/<種目>.json   各ワーカーが書く途中の結果（全レップの行）
 *   <日付>-<sha>-<名前空間>-<規模>.md           表（Markdown）
 *   <日付>-<sha>-<名前空間>-<規模>.summary.json  表（JSON）と実行の記録
 *   <日付>-<sha>-<名前空間>-<規模>.rows.json     全レップ・全セットの行
 */
import { execSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { GENERATOR_VERSION } from '../sim/scene'
import { buildSections } from './metrics'
import type { Data, Section } from './metrics'
import { CELLS, EXERCISES } from './conditions'
import { codesOf } from './runner'
import { SAFETY_CODES } from '../advice'
import type { RepRow, SetRow } from './runner'

export const RESULTS_DIR = join(process.cwd(), 'bench-results')

export interface RunMeta {
  date: string
  sha: string
  ns: string
  scale: string
  setsPerCell: number
  generator: string
  elapsedSec: number
  node: string
  exercises: string[]
  note?: string
  /** 調整の対象の定数の差し替え（BENCH_TUNING）。無ければ省略 */
  tuning?: unknown
  /** 種目ごとの崩れの code の並び（rows.json の lv・dt・jd・dtP の並びと同じ）と、安全に関わる code（tune.ts が読む） */
  faultCodes?: Record<string, string[]>
  safetyCodes?: string[]
}

export function gitSha(): string {
  if (process.env.BENCH_SHA) return process.env.BENCH_SHA
  try {
    return execSync('git rev-parse --short HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim() || 'nogit'
  } catch {
    return 'nogit'
  }
}

export const today = (): string => new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' })

const REP_COLS = ['ti', 'a', 'b', 'c', 'tt', 'ta', 'eB', 'cB', 'eA', 'cA', 'ea', 'ca', 'conf', 'use', 'pl', 'er', 'be', 'mir', 'view', 'vok', 'wt', 'phi', 'lv', 'dt', 'jd', 'dtP', 'co', 'bar'] as const
const r3 = (v: number): number | null => (Number.isFinite(v) ? Math.round(v * 1000) / 1000 : null)

export function savePart(runId: string, ex: string, data: Data): void {
  const dir = join(RESULTS_DIR, '.parts', runId)
  mkdirSync(dir, { recursive: true })
  const idx = new Map<SetRow, number>()
  data.sets.forEach((s, i) => idx.set(s, i))
  const reps = data.reps.map(r => [idx.get(r.s), ...REP_COLS.map(k => (typeof r[k] === 'number' ? r3(r[k] as number) : r[k]))])
  writeFileSync(join(dir, `${ex}.json`), JSON.stringify({ sets: data.sets, repCols: ['si', ...REP_COLS], reps }))
}

export function loadParts(runId: string): Data {
  const dir = join(RESULTS_DIR, '.parts', runId)
  const sets: SetRow[] = []
  const reps: RepRow[] = []
  if (!existsSync(dir)) return { sets, reps }
  for (const file of readdirSync(dir).sort()) {
    const part = JSON.parse(readFileSync(join(dir, file), 'utf8')) as { sets: SetRow[]; repCols: string[]; reps: unknown[][] }
    const base = sets.length
    sets.push(...part.sets)
    for (const row of part.reps) {
      const o: Record<string, unknown> = { s: sets[base + (row[0] as number)] }
      part.repCols.forEach((c, i) => {
        if (i > 0) o[c] = row[i] === null ? NaN : row[i]
      })
      reps.push(o as unknown as RepRow)
    }
  }
  return { sets, reps }
}

export function renderMarkdown(meta: RunMeta, sections: Section[]): string {
  const lines: string[] = []
  lines.push(`# 動画フォーム採点 合成ベンチ結果（${meta.ns}・${meta.scale}）`)
  lines.push('')
  lines.push(`- 日付 ${meta.date}／コミット ${meta.sha}／生成器 ${meta.generator}／名前空間 ${meta.ns}／規模 ${meta.scale}（1 セルあたり ${meta.setsPerCell} セット）／所要 ${Math.round(meta.elapsedSec)} 秒／Node ${meta.node}`)
  lines.push(`- 種目：${meta.exercises.join('・')}`)
  if (meta.note) lines.push(`- ${meta.note}`)
  lines.push('- これは作り物の姿勢データでの「測り方の特性」。角度の絶対値の補正や臨床上の境目の変更には使わない（仕様 5.1 節）。実機の偏りは生成器に入っていない。')
  lines.push('')
  for (const s of sections) {
    lines.push(`## ${s.title}`)
    lines.push('')
    if (s.note) {
      lines.push(s.note)
      lines.push('')
    }
    lines.push(`| ${s.headers.join(' | ')} |`)
    lines.push(`| ${s.headers.map(() => '---').join(' | ')} |`)
    for (const r of s.rows) lines.push(`| ${r.join(' | ')} |`)
    lines.push('')
  }
  return lines.join('\n')
}

/** 前回の summary.json（同じ名前空間・規模）との差分表（種目ごとの要約・良い条件） */
function diffSections(sections: Section[], prevPath: string | undefined): Section[] {
  if (!prevPath) return []
  const prev = JSON.parse(readFileSync(prevPath, 'utf8')) as { meta: RunMeta; sections: Section[] }
  const out: Section[] = []
  for (const id of ['summary', 'good']) {
    const cur = sections.find(s => s.id === id)
    const old = prev.sections.find(s => s.id === id)
    if (!cur || !old) continue
    const rows = cur.rows.map(r => {
      const o = old.rows.find(x => x[0] === r[0])
      return r.map((v, i) => {
        if (i === 0 || !o) return v
        const a = parseFloat(String(v))
        const b = parseFloat(String(o[i]))
        return Number.isFinite(a) && Number.isFinite(b) ? `${v} (${a - b >= 0 ? '+' : ''}${(a - b).toFixed(2)})` : v
      })
    })
    out.push({ id: `diff-${id}`, title: `前回（${prev.meta.date}・${prev.meta.sha}）との差：${cur.title}`, headers: cur.headers, rows })
  }
  return out
}

/** 途中の結果を集めて、Markdown・JSON を書く。書いたファイルのパスを返す */
export function finalize(runId: string, meta: Omit<RunMeta, 'date' | 'sha' | 'generator' | 'node'>): string | undefined {
  const data = loadParts(runId)
  if (data.sets.length === 0) return undefined
  const full: RunMeta = { ...meta, date: today(), sha: gitSha(), generator: GENERATOR_VERSION, node: process.version }
  if (process.env.BENCH_TUNING) full.tuning = JSON.parse(process.env.BENCH_TUNING)
  full.faultCodes = Object.fromEntries(EXERCISES.map(ex => [ex, codesOf(ex)]))
  full.safetyCodes = [...SAFETY_CODES]
  const names: Record<number, string> = {}
  for (const c of CELLS) names[c.id] = c.name
  const sections = buildSections(data, names)
  mkdirSync(RESULTS_DIR, { recursive: true })
  const tag = process.env.BENCH_TAG ? `-${process.env.BENCH_TAG}` : ''
  const stem = process.env.BENCH_OUT ? process.env.BENCH_OUT : `${full.date}-${full.sha}${tag}-${full.ns}-${full.scale}`
  // 前回との差分表：BENCH_PREV（summary.json のパス）を指定したときだけ作る
  const prev = process.env.BENCH_PREV && existsSync(process.env.BENCH_PREV) ? process.env.BENCH_PREV : undefined
  const all = [...sections, ...diffSections(sections, prev)]
  writeFileSync(join(RESULTS_DIR, `${stem}.md`), renderMarkdown(full, all))
  writeFileSync(join(RESULTS_DIR, `${stem}.summary.json`), JSON.stringify({ meta: full, sections: all }, null, 1))
  const idx = new Map<SetRow, number>()
  data.sets.forEach((s, i) => idx.set(s, i))
  writeFileSync(
    join(RESULTS_DIR, `${stem}.rows.json`),
    JSON.stringify({ meta: full, sets: data.sets, repCols: ['si', ...REP_COLS], reps: data.reps.map(r => [idx.get(r.s), ...REP_COLS.map(k => (typeof r[k] === 'number' ? r3(r[k] as number) : r[k]))]) }),
  )
  rmSync(join(RESULTS_DIR, '.parts', runId), { recursive: true, force: true })
  return join(RESULTS_DIR, `${stem}.md`)
}

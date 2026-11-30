/**
 * 試験専用：1 種目分のベンチを回す（*.bench-run.ts から呼ぶ）。
 * 環境変数：BENCH_SCALE（quick／standard）・BENCH_NS（tune／val／ood。既定 tune）・BENCH_SETS（1 セルのセット数の上書き）・
 * BENCH_CELLS（"0,1,2" のようにセルを絞る）・BENCH_RUN_ID（globalSetup が決める）。
 */
import { makeSceneV2 } from '../sim/scene'
import type { Ex } from '../sim/types'
import { CELLS, overridesFor, SCALES } from './conditions'
import type { BenchScale } from './conditions'
import { savePart } from './report'
import { runSet } from './runner'
import type { RepRow, SetRow } from './runner'

export function benchConfig(): { ns: string; scale: BenchScale; setsPerCell: number; runId: string; cells: number[] } {
  const scaleName = process.env.BENCH_SCALE === 'quick' ? 'quick' : 'standard'
  const scale = SCALES[scaleName]
  const sets = Number(process.env.BENCH_SETS)
  const cells = (process.env.BENCH_CELLS ?? '').split(',').filter(s => s.trim() !== '').map(Number).filter(Number.isFinite)
  return {
    ns: process.env.BENCH_NS ?? 'tune',
    scale,
    setsPerCell: Number.isFinite(sets) && sets > 0 ? sets : scale.setsPerCell,
    runId: process.env.BENCH_RUN_ID ?? 'adhoc',
    cells: cells.length ? cells : CELLS.map(c => c.id),
  }
}

export function runExerciseBench(ex: Ex): void {
  const cfg = benchConfig()
  const sets: SetRow[] = []
  const reps: RepRow[] = []
  const t0 = Date.now()
  for (const cell of CELLS.filter(c => cfg.cells.includes(c.id))) {
    const ov = overridesFor(cfg.ns, cell, ex)
    for (let s = 0; s < cfg.setsPerCell; s++) {
      const sc = makeSceneV2({ ex, seed: { ns: cfg.ns, ex, cell: cell.id, set: s }, overrides: ov })
      const r = runSet(sc, cfg.ns, cell.id, s)
      sets.push(r.set)
      reps.push(...r.reps)
    }
    console.log(`[bench] ${ex} cell ${cell.id}:${cell.name} done (${sets.length} sets, ${Math.round((Date.now() - t0) / 1000)}s)`)
  }
  savePart(cfg.runId, ex, { sets, reps })
}

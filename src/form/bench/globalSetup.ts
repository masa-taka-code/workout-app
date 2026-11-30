/**
 * 試験専用：vitest の globalSetup。実行の識別子を決め、全ファイルが終わったあとに結果を集めて Markdown・JSON を書く。
 */
import { SCALES } from './conditions'
import { EXERCISES } from './conditions'
import { finalize, today, gitSha } from './report'

export default function setup(): () => void {
  const runId = `${today()}-${gitSha()}-${Date.now()}`
  process.env.BENCH_RUN_ID = runId
  const t0 = Date.now()
  return () => {
    const scaleName = process.env.BENCH_SCALE === 'quick' ? 'quick' : 'standard'
    const sets = Number(process.env.BENCH_SETS)
    const path = finalize(runId, {
      ns: process.env.BENCH_NS ?? 'tune',
      scale: scaleName,
      setsPerCell: Number.isFinite(sets) && sets > 0 ? sets : SCALES[scaleName].setsPerCell,
      elapsedSec: (Date.now() - t0) / 1000,
      exercises: EXERCISES,
      note: process.env.BENCH_NOTE,
    })
    console.log(path ? `[bench] 結果：${path}` : '[bench] 結果がありません')
  }
}

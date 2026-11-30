/**
 * 合成ベンチ用の vitest 設定。`npm test`（vite.config.ts の既定の対象 *.test.ts）とは別で、
 * *.bench-run.ts だけを対象にする。CI（.github/workflows/deploy.yml）には入れない。
 *   npm run bench        標準（9 種目 × 24 セル × 100 セット）
 *   npm run bench:quick  小さい版（1 セル 10 セット）
 * 環境変数：BENCH_NS（tune／val／ood）・BENCH_SETS・BENCH_CELLS・BENCH_NOTE
 */
import { availableParallelism } from 'node:os'
import { defineConfig } from 'vitest/config'

export default defineConfig(({ mode }) => {
  // npm run bench:quick は --mode quick で呼ぶ
  process.env.BENCH_SCALE ??= mode === 'quick' ? 'quick' : 'standard'
  return {
    test: {
      include: ['src/form/bench/*.bench-run.ts'],
      environment: 'node',
      pool: 'threads',
      maxWorkers: Math.min(4, availableParallelism()),
      testTimeout: 0,
      hookTimeout: 0,
      globalSetup: ['src/form/bench/globalSetup.ts'],
      reporters: ['default'],
    },
  }
})

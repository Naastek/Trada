import { defineConfig } from 'vitest/config'

// HTTP listeners, backup directories and pg-mem baselines are worker-local.
// Dedicated PostgreSQL acceptance retains its existing serial execution until
// connection capacity and cross-schema lock isolation have separate evidence.
const externalPostgres = Boolean(process.env.STOKA_PRODUCT_UNITS_TEST_DATABASE_URL
  || process.env.STOKA_FEISHU_INVENTORY_TEST_DATABASE_URL)

export default defineConfig({
  test: {
    environment: 'node',
    globals: true,
    include: ['server/**/*.test.ts', 'tests/**/*.test.ts'],
    testTimeout: 30000,
    pool: 'forks',
    isolate: true,
    fileParallelism: !externalPostgres,
    maxWorkers: externalPostgres ? 1 : 2,
  },
})

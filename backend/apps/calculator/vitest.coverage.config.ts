import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    environment: 'node',
    fileParallelism: false,
    isolate: true,
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json-summary'],
      include: ['src/**/*.ts', 'server/**/*.ts'],
      exclude: ['**/*.{test,spec}.ts', '**/*.d.ts', '**/{test,tests,__tests__,dist,dist-server}/**'],
      reportsDirectory: './coverage/pilot',
    },
  },
})

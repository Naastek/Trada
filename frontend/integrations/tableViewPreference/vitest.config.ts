import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    environment: 'node',
    include: [
      'frontend/integrations/tableViewPreference/**/*.test.ts',
      'frontend/integrations/tableViewPreference/**/*.test.tsx',
    ],
  },
})

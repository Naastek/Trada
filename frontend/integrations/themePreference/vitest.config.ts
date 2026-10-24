import { defineConfig } from 'vitest/config'

export default defineConfig({ test: { environment: 'node', include: ['frontend/integrations/themePreference/**/*.test.ts', 'frontend/integrations/themePreference/**/*.test.tsx'] } })

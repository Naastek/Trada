import { defineConfig } from 'vite'
import { fileURLToPath } from 'node:url'

export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  esbuild: { jsx: 'automatic' },
  server: { host: '127.0.0.1', port: 5198, strictPort: true },
  build: { outDir: '../../../.codex-local/user-guide-preview/dist', emptyOutDir: true },
})

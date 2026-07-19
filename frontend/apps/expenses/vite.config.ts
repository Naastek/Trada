import { fileURLToPath, URL } from 'node:url'

import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'
import { defaultViteApiProxyTarget } from '@trada/shared/runtimeTopology'

const apiProxyTarget = process.env.EXPENSES_DEV_SERVER_URL?.trim() || defaultViteApiProxyTarget('expenses')
const passAuthApiProxyTarget = process.env.PASSAUTH_DEV_SERVER_URL?.trim() || defaultViteApiProxyTarget('passauth')

export default defineConfig({
  base: './',
  plugins: [react()],
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  server: {
    proxy: {
      '/trada/passauth/api': { target: passAuthApiProxyTarget, changeOrigin: true, rewrite: (path) => path.replace(/^\/trada\/passauth\/api/, '/api') },
      '/trada/expenses/api': { target: apiProxyTarget, changeOrigin: true, rewrite: (path) => path.replace(/^\/trada\/expenses\/api/, '/api') },
      '/api': { target: apiProxyTarget, changeOrigin: true },
    },
  },
  test: { environment: 'jsdom', setupFiles: './src/test/setup.ts', globals: true },
})

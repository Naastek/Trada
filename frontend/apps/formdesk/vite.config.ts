import { fileURLToPath, URL } from 'node:url'

import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'
import { defaultViteApiProxyTarget } from '@trada/shared/runtimeTopology'

const apiProxyTarget = process.env.FORMDESK_DEV_SERVER_URL?.trim() || defaultViteApiProxyTarget('formdesk')
const passAuthApiProxyTarget = process.env.PASSAUTH_DEV_SERVER_URL?.trim() || defaultViteApiProxyTarget('passauth')

export default defineConfig({
  base: './',
  plugins: [react()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: {
    proxy: {
      '/Trada/passauth/api': {
        target: passAuthApiProxyTarget,
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/Trada\/passauth\/api/, '/api'),
      },
      '/Trada/formdesk/api': {
        target: apiProxyTarget,
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/Trada\/formdesk\/api/, '/api'),
      },
      '/formdesk/api': {
        target: apiProxyTarget,
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/formdesk\/api/, '/api'),
      },
      '/api': {
        target: apiProxyTarget,
        changeOrigin: true,
      },
    },
  },
  test: {
    environment: 'jsdom',
    setupFiles: './src/test/setup.ts',
    globals: true,
  },
})

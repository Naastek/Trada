import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { defaultViteApiProxyTarget } from '@trada/shared/runtimeTopology'

const apiProxyTarget = process.env.STOKA_DEV_SERVER_URL?.trim() || defaultViteApiProxyTarget('stoka')

export default defineConfig({
  base: './',
  plugins: [react()],
  server: {
    proxy: {
      '/api': apiProxyTarget,
    },
  },
})

import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { defaultViteApiProxyTarget } from '@trada/shared/runtimeTopology'

const apiProxyTarget = process.env.STOKA_DEV_SERVER_URL?.trim() || defaultViteApiProxyTarget('stoka')

export default defineConfig({
  base: './',
  plugins: [react()],
  build: {
    rollupOptions: {
      output: {
        chunkFileNames: 'assets/[name]-[hash]-date-picker.js',
        entryFileNames: 'assets/[name]-[hash]-date-picker.js',
      },
    },
  },
  server: {
    proxy: {
      '/Trada/stoka/api': {
        target: apiProxyTarget,
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/Trada\/stoka\/api/, '/api'),
      },
      '/stoka/api': {
        target: apiProxyTarget,
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/stoka\/api/, '/api'),
      },
      '/api': apiProxyTarget,
    },
  },
})

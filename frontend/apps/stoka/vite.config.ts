import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { defaultViteApiProxyTarget } from '@trada/shared/runtimeTopology'

const apiProxyTarget = process.env.STOKA_DEV_SERVER_URL?.trim() || defaultViteApiProxyTarget('stoka')
const passAuthApiProxyTarget = process.env.PASSAUTH_DEV_SERVER_URL?.trim() || defaultViteApiProxyTarget('passauth')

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
      '/Trada/passauth/api': {
        target: passAuthApiProxyTarget,
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/Trada\/passauth\/api/, '/api'),
      },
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

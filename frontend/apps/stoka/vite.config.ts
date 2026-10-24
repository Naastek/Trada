import { createTradaReleasePlugin } from '../../../trada/tooling/config-presets/release'
import { createTradaThemeBootPlugin } from '../../../trada/tooling/config-presets/theme-boot'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { defaultViteApiProxyTarget } from '@trada/shared/runtimeTopology'
import { createTradaApiProxy } from '../../../trada/tooling/config-presets/vite'

const apiProxyTarget = process.env.STOKA_DEV_SERVER_URL?.trim() || defaultViteApiProxyTarget('stoka')
const passAuthApiProxyTarget = process.env.PASSAUTH_DEV_SERVER_URL?.trim() || defaultViteApiProxyTarget('passauth')
const folioApiProxyTarget = process.env.FOLIO_DEV_SERVER_URL?.trim() || defaultViteApiProxyTarget('folio')

export default defineConfig({
  base: './',
  plugins: [react(), createTradaThemeBootPlugin('stoka'), createTradaReleasePlugin({ appKey: 'stoka' })],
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
      ...createTradaApiProxy({ application: 'stoka', apiProxyTarget, passAuthApiProxyTarget }),
      '/trada/folio/api': { target: folioApiProxyTarget, changeOrigin: true, rewrite: (path: string) => path.replace('/trada/folio/api', '/api') },
      '/api': apiProxyTarget,
    },
  },
})

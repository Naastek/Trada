import react from '@vitejs/plugin-react'
import { createTradaReleasePlugin } from '../../../trada/tooling/config-presets/release'
import { createTradaThemeBootPlugin } from '../../../trada/tooling/config-presets/theme-boot'
import { defineConfig } from 'vitest/config'
import { defaultViteApiProxyTarget } from '@trada/shared/runtimeTopology'
import { createTradaApiProxy } from '../../../trada/tooling/config-presets/vite'

const apiProxyTarget = process.env.LABEL_DEV_SERVER_URL?.trim() || defaultViteApiProxyTarget("label")
const passAuthApiProxyTarget = process.env.PASSAUTH_DEV_SERVER_URL?.trim() || defaultViteApiProxyTarget('passauth')
const folioApiProxyTarget = process.env.FOLIO_DEV_SERVER_URL?.trim() || defaultViteApiProxyTarget('folio')

export default defineConfig({
  base: './',
  plugins: [react(), createTradaThemeBootPlugin('label'), createTradaReleasePlugin({ appKey: 'label' })],
  server: {
    port: 5184,
    strictPort: true,
    proxy: {
      ...createTradaApiProxy({ application: "label", apiProxyTarget, passAuthApiProxyTarget }),
      '/trada/folio/api': { target: folioApiProxyTarget, changeOrigin: true, rewrite: (path) => path.replace('/trada/folio/api', '/api') },
    },
  },
  test: { environment: 'jsdom', setupFiles: './src/test/setup.ts', globals: true },
})

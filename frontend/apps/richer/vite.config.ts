import { createTradaReleasePlugin } from '../../../trada/tooling/config-presets/release'
import { createTradaThemeBootPlugin } from '../../../trada/tooling/config-presets/theme-boot'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'
import { defaultViteApiProxyTarget } from '@trada/shared/runtimeTopology'
import { createTradaApiProxy } from '../../../trada/tooling/config-presets/vite'

const apiProxyTarget = process.env.RICHER_DEV_SERVER_URL?.trim() || defaultViteApiProxyTarget("richer")
const passAuthApiProxyTarget = process.env.PASSAUTH_DEV_SERVER_URL?.trim() || defaultViteApiProxyTarget('passauth')
const folioApiProxyTarget = process.env.FOLIO_DEV_SERVER_URL?.trim() || defaultViteApiProxyTarget('folio')

export default defineConfig({
  base: './',
  plugins: [react(), createTradaThemeBootPlugin('richer'), createTradaReleasePlugin({ appKey: 'richer' })],
  server: { port: 5180, proxy: {
    ...createTradaApiProxy({ application: "richer", apiProxyTarget, passAuthApiProxyTarget }),
    '/trada/folio/api': { target: folioApiProxyTarget, changeOrigin: true, rewrite: (path: string) => path.replace('/trada/folio/api', '/api') },
  } },
  test: { environment: 'jsdom', setupFiles: './src/test/setup.ts', globals: true },
})

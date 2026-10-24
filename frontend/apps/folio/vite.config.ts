import react from '@vitejs/plugin-react'
import { createTradaReleasePlugin } from '../../../trada/tooling/config-presets/release'
import { createTradaThemeBootPlugin } from '../../../trada/tooling/config-presets/theme-boot'
import { defineConfig } from 'vitest/config'
import { defaultViteApiProxyTarget } from '@trada/shared/runtimeTopology'
import { createTradaApiProxy } from '../../../trada/tooling/config-presets/vite'

const apiProxyTarget = process.env.FOLIO_DEV_SERVER_URL?.trim() || defaultViteApiProxyTarget('folio')
const passAuthApiProxyTarget = process.env.PASSAUTH_DEV_SERVER_URL?.trim() || defaultViteApiProxyTarget('passauth')

export default defineConfig({
  base: './',
  plugins: [react(), createTradaThemeBootPlugin('folio'), createTradaReleasePlugin({ appKey: 'folio' })],
  server: { port: 5182, strictPort: true, proxy: createTradaApiProxy({ application: 'folio', apiProxyTarget, passAuthApiProxyTarget }) },
  test: { environment: 'jsdom', setupFiles: './src/test/setup.ts', globals: true },
})

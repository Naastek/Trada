import { createTradaReleasePlugin } from '../../../trada/tooling/config-presets/release'
import { createTradaThemeBootPlugin } from '../../../trada/tooling/config-presets/theme-boot'
import { fileURLToPath, URL } from 'node:url'

import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'
import { defaultViteApiProxyTarget } from '@trada/shared/runtimeTopology'
import { createTradaApiProxy } from '../../../trada/tooling/config-presets/vite'

const apiProxyTarget = process.env.EXPENSES_DEV_SERVER_URL?.trim() || defaultViteApiProxyTarget('expenses')
const passAuthApiProxyTarget = process.env.PASSAUTH_DEV_SERVER_URL?.trim() || defaultViteApiProxyTarget('passauth')

export default defineConfig({
  base: './',
  plugins: [react(), createTradaThemeBootPlugin('expenses'), createTradaReleasePlugin({ appKey: 'expenses' })],
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  server: {
    proxy: createTradaApiProxy({ application: 'expenses', apiProxyTarget, passAuthApiProxyTarget }),
  },
  test: { environment: 'jsdom', setupFiles: './src/test/setup.ts', globals: true },
})

import react from '@vitejs/plugin-react'
import { createTradaReleasePlugin } from '../../../trada/tooling/config-presets/release'
import { createTradaThemeBootPlugin } from '../../../trada/tooling/config-presets/theme-boot'
import { defineConfig } from 'vitest/config'
import { defaultViteApiProxyTarget } from '@trada/shared/runtimeTopology'
import { createTradaApiProxy } from '../../../trada/tooling/config-presets/vite'

const apiProxyTarget = process.env.PACTA_DEV_SERVER_URL?.trim() || defaultViteApiProxyTarget('pacta')
const passAuthApiProxyTarget = process.env.PASSAUTH_DEV_SERVER_URL?.trim() || defaultViteApiProxyTarget('passauth')

export default defineConfig({
  base: './',
  plugins: [react(), createTradaThemeBootPlugin('pacta'), createTradaReleasePlugin({ appKey: 'pacta' })],
  server: {
    port: 5185,
    strictPort: true,
    proxy: createTradaApiProxy({
      application: 'pacta',
      apiProxyTarget,
      passAuthApiProxyTarget,
    }),
  },
  test: {
    environment: 'jsdom',
    setupFiles: './src/test/setup.ts',
    globals: true,
  },
})

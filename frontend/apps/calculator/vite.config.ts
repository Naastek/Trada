import { createTradaReleasePlugin } from '../../../trada/tooling/config-presets/release'
import { createTradaThemeBootPlugin } from '../../../trada/tooling/config-presets/theme-boot'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'
import { defaultViteApiProxyTarget } from '@trada/shared/runtimeTopology'
import { createTradaApiProxy } from '../../../trada/tooling/config-presets/vite'

const apiProxyTarget = process.env.CALCULATOR_DEV_SERVER_URL?.trim() || defaultViteApiProxyTarget("calculator")
const passAuthApiProxyTarget = process.env.PASSAUTH_DEV_SERVER_URL?.trim() || defaultViteApiProxyTarget('passauth')

export default defineConfig({
  base: './',
  plugins: [react(), createTradaThemeBootPlugin('calculator'), createTradaReleasePlugin({ appKey: 'calculator' })],
  server: { host: '127.0.0.1', port: 5181, proxy: createTradaApiProxy({ application: "calculator", apiProxyTarget, passAuthApiProxyTarget }) },
  test: { environment: 'jsdom', setupFiles: './src/test/setup.ts', globals: true },
})

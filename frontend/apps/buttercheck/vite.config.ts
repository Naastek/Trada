import react from '@vitejs/plugin-react'
import { createTradaReleasePlugin } from '../../../trada/tooling/config-presets/release'
import { defineConfig } from 'vitest/config'
import { defaultViteApiProxyTarget } from '@trada/shared/runtimeTopology'
import { createTradaApiProxy } from '../../../trada/tooling/config-presets/vite'

const apiProxyTarget = process.env.BUTTERCHECK_DEV_SERVER_URL?.trim() || defaultViteApiProxyTarget("buttercheck")
const passAuthApiProxyTarget = process.env.PASSAUTH_DEV_SERVER_URL?.trim() || defaultViteApiProxyTarget('passauth')

export default defineConfig({
  base: './',
  plugins: [react(), createTradaReleasePlugin({ appKey: 'buttercheck' })],
  server: { port: 5183, proxy: createTradaApiProxy({ application: "buttercheck", apiProxyTarget, passAuthApiProxyTarget }) },
  test: { environment: 'jsdom', setupFiles: './src/test/setup.ts', globals: true },
})

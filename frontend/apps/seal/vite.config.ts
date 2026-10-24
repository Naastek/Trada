import { createTradaReleasePlugin } from '../../../trada/tooling/config-presets/release'
import { createTradaThemeBootPlugin } from '../../../trada/tooling/config-presets/theme-boot'
import { fileURLToPath, URL } from 'node:url'

import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'
import { defaultViteApiProxyTarget } from '@trada/shared/runtimeTopology'
import { createTradaApiProxy } from '../../../trada/tooling/config-presets/vite'

const apiProxyTarget = process.env.SEAL_DEV_SERVER_URL?.trim() || defaultViteApiProxyTarget('seal')
const passAuthApiProxyTarget = process.env.PASSAUTH_DEV_SERVER_URL?.trim() || defaultViteApiProxyTarget('passauth')

export default defineConfig({
  base: './',
  plugins: [react(), createTradaThemeBootPlugin('seal'), createTradaReleasePlugin({ appKey: 'seal' })],
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: 'pdf-vendor',
              test: /node_modules[\\/]pdfjs-dist[\\/]/,
              priority: 20,
            },
          ],
        },
      },
    },
  },
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: {
    proxy: createTradaApiProxy({ application: 'seal', apiProxyTarget, passAuthApiProxyTarget }),
  },
  test: {
    environment: 'jsdom',
    setupFiles: './src/test/setup.ts',
    globals: true,
  },
})

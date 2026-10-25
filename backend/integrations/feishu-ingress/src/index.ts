import { getTradaApp } from '@trada/shared/appManifest'
import { loadIngressConfig } from './config.js'
import { createIngressController, type IngressController } from './router.js'

/**
 * The only host-facing entry point. PassAuth gets an opaque Router/controller;
 * this package owns credential loading, provider verification and discovery.
 */
export function loadFeishuIngressFromEnvironment(env: NodeJS.ProcessEnv = process.env): IngressController | null {
  const config = loadIngressConfig(env)
  if (!config) return null
  return createIngressController({
    config,
    fixedOrigins: {
      seal: `http://127.0.0.1:${getTradaApp('seal').localPort}`,
      expenses: `http://127.0.0.1:${getTradaApp('expenses').localPort}`,
    },
  })
}

export type { IngressController } from './router.js'

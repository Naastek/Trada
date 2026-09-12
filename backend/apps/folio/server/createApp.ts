import express from 'express'
import { getTradaApp } from '@trada/shared/appManifest'

const appDefinition = getTradaApp('folio')

/** Health-only service. No business routes are registered by the scaffold. */
export function createApp() {
  const app = express()
  app.disable('x-powered-by')
  app.get('/api/health', (_request, response) => {
    response.json({ status: 'ok', app: appDefinition.key, runtimeEnabled: appDefinition.runtimeEnabled })
  })
  return app
}

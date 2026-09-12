import { createApp } from './createApp.js'
import { getTradaApp } from '@trada/shared/appManifest'

const definition = getTradaApp('folio')
const host = process.env.HOST?.trim() || '127.0.0.1'
const configuredPort = Number(process.env.PORT ?? definition.localPort)
if (!Number.isInteger(configuredPort) || configuredPort < 1 || configuredPort > 65_535) {
  throw new Error('PORT must be a valid TCP port')
}

createApp().listen(configuredPort, host, () => {
  console.log("资料中心 health-only API listening on " + `http://${host}:${configuredPort}`)
})

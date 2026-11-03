import { mkdirSync } from 'node:fs'
import { dirname, isAbsolute, resolve } from 'node:path'
import { parsePlatformAuthMode, parsePlatformAuthVerifyUrl, assertStrongProductionSecret, isProductionLikeEnvironment } from '@trada/shared/moduleAccess'
import { localHttpOrigin, TRADA_LOCAL_PORTS } from '@trada/shared/runtimeTopology'

import { createApp } from './createApp.js'
import { createRepository } from './repository.js'

const internalToken = process.env.TRADA_INTERNAL_TOKEN?.trim()
if (isProductionLikeEnvironment(process.env.NODE_ENV)) assertStrongProductionSecret('TRADA_INTERNAL_TOKEN', internalToken)

const host = process.env.HOST?.trim() || '127.0.0.1'
const port = Number(process.env.PORT ?? TRADA_LOCAL_PORTS.label)
if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error('PORT must be a valid TCP port')
const rawPath = process.env.SQLITE_PATH?.trim() || 'data/label.sqlite'
const sqlitePath = isAbsolute(rawPath) ? rawPath : resolve(process.cwd(), rawPath)
mkdirSync(dirname(sqlitePath), { recursive: true })
const platformAuthMode = parsePlatformAuthMode(process.env.PLATFORM_AUTH_MODE, 'required')
if (platformAuthMode !== 'required') throw new Error('Label 仅支持 PassAuth required 模式')
const platformAuthVerifyUrl = parsePlatformAuthVerifyUrl(process.env.PLATFORM_AUTH_VERIFY_URL ?? localHttpOrigin(TRADA_LOCAL_PORTS.passauth), platformAuthMode)
const token = process.env.FOLIO_LABEL_TOKEN?.trim()
if (isProductionLikeEnvironment(process.env.NODE_ENV)) assertStrongProductionSecret('FOLIO_LABEL_TOKEN', token)
const repository = createRepository(sqlitePath)
const server = createApp(repository, { internalToken,
  platformAuthMode, platformAuthVerifyUrl,
  platformSessionCookieName: process.env.PLATFORM_SESSION_COOKIE_NAME?.trim() || 'passauth_session',
  folio: { baseUrl: process.env.FOLIO_BASE_URL?.trim() || localHttpOrigin(TRADA_LOCAL_PORTS.folio), token },
}).listen(port, host, () => console.log(`Label API listening on http://${host}:${port}`))
function shutdown() { server.close(() => { repository.close(); process.exit(0) }) }
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)

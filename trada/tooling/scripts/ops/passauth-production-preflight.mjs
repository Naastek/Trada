import { loadPlatformConfig } from '../../../../backend/apps/platform/dist-server/server/env.js'

const config = loadPlatformConfig(process.env, process.cwd())

if (!config.secureSessionCookie) {
  throw new Error('PassAuth production preflight failed: PLATFORM_SESSION_COOKIE_SECURE must be true or omitted')
}

if (config.trustProxy === false) {
  throw new Error('PassAuth production preflight failed: PLATFORM_TRUST_PROXY must trust the TLS reverse proxy')
}

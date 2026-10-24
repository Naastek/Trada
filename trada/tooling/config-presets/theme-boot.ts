import { createHash } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Plugin } from 'vite'
import { getTradaApp, type AppKey } from '@trada/shared/appManifest'

/** Identical classic-script bytes for every runtime App. Identity is unknown at this point. */
export const THEME_BOOT_SOURCE = '(function(){document.documentElement.dataset.theme="turquoise"})()\n'

export function themeBootAssetName(source = THEME_BOOT_SOURCE): string {
  const hash = createHash('sha256').update(source).digest('hex').slice(0, 12)
  return `assets/theme-boot.${hash}.js`
}

export function themeBootUrl(appKey: AppKey, source = THEME_BOOT_SOURCE): string {
  return `${getTradaApp(appKey).publicBasePath}${themeBootAssetName(source)}`
}

export function injectThemeBootHtml(html: string, appKey: AppKey, source = THEME_BOOT_SOURCE): string {
  if (!/<head(?:\s[^>]*)?>/i.test(html)) throw new Error(`Theme boot: ${appKey} HTML has no head`)
  if (/theme-boot\.[a-f0-9]+\.js/i.test(html)) throw new Error(`Theme boot: ${appKey} HTML already contains a boot script`)
  return html.replace(/<head(?:\s[^>]*)?>/i, (head) => `${head}\n    <script src="${themeBootUrl(appKey, source)}"></script>`)
}

export function serveThemeBootScript(request: IncomingMessage, response: ServerResponse, url: string): boolean {
  if (request.url?.split('?')[0] !== url) return false
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.writeHead(405, { Allow: 'GET, HEAD' }).end()
    return true
  }
  response.writeHead(200, {
    'Content-Type': 'application/javascript; charset=utf-8',
    'Content-Length': Buffer.byteLength(THEME_BOOT_SOURCE),
    'Cache-Control': 'no-cache',
    'X-Content-Type-Options': 'nosniff',
  })
  response.end(request.method === 'HEAD' ? undefined : THEME_BOOT_SOURCE)
  return true
}

export function createTradaThemeBootPlugin(appKey: AppKey): Plugin {
  const url = themeBootUrl(appKey)
  return {
    name: 'trada-theme-boot',
    transformIndexHtml: {
      order: 'post',
      handler(html) { return injectThemeBootHtml(html, appKey) },
    },
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        if (!serveThemeBootScript(request, response, url)) next()
      })
    },
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: themeBootAssetName(), source: THEME_BOOT_SOURCE })
    },
  }
}

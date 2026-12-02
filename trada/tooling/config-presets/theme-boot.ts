import { createHash } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Plugin } from 'vite'
import { getTradaApp, type AppKey } from '@trada/shared/appManifest'

/** Identical classic-script bytes for every runtime App. Safely restores cached theme & sidebar collapse state before first paint. */
export const THEME_BOOT_SOURCE =
  '(function(){var r=document.documentElement;r.dataset.theme="turquoise";try{' +
  'var p=location.pathname||"";if(p==="/trada"||p==="/trada/"||p.indexOf("/trada/login")===0){r.dataset.tradaBootNoSession="1";return}' +
  'var raw=localStorage.getItem("trada.shell.session.v1");if(!raw){r.dataset.tradaBootNoSession="1";return}' +
  'var s=JSON.parse(raw);if(!s||typeof s!=="object"||typeof s.authUserId!=="string"||!s.authUserId||typeof s.savedAt!=="number"||Date.now()-s.savedAt>1800000){r.dataset.tradaBootNoSession="1";return}' +
  'if(localStorage.getItem("trada.sidebar.collapsed.v1")==="1"||(p.indexOf("/trada/stoka")===0&&localStorage.getItem("stoka:sidebar")==="collapsed")){r.dataset.tradaSidebarCollapsed="1"}' +
  'if(s.preview)return;' +
  'var tr=localStorage.getItem("trada.theme.v1:"+s.authUserId);if(!tr)return;' +
  'var t=JSON.parse(tr);if(t&&typeof t==="object"&&t.version===1&&(t.theme==="turquoise"||t.theme==="indigo"||t.theme==="terracotta"||t.theme==="graphite")){r.dataset.theme=t.theme}' +
  '}catch(e){}})()\n'

function escapeHtmlText(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!)
}

export function buildStaticBootShellMarkup(appKey: AppKey): string {
  const app = getTradaApp(appKey)
  return (
    `<div class="app-shell trada-boot-shell" aria-hidden="true">` +
    `<aside class="sidebar"><div class="sidebar-top"><div class="brand-block">` +
    `<strong>${escapeHtmlText(app.label)}</strong><span>${escapeHtmlText(app.chineseName)}</span>` +
    `</div></div></aside>` +
    `<main class="main-content"><div class="app-shell__main-viewport"></div></main>` +
    `</div>`
  )
}

export function themeBootAssetName(source = THEME_BOOT_SOURCE): string {
  const hash = createHash('sha256').update(source).digest('hex').slice(0, 12)
  return `assets/theme-boot.${hash}.js`
}

export function themeBootUrl(appKey: AppKey, source = THEME_BOOT_SOURCE): string {
  return `${getTradaApp(appKey).publicBasePath}${themeBootAssetName(source)}`
}

export const SHARED_FONT_FACE_URLS = [
  '/trada/fonts/hanken-grotesk/face.css',
  '/trada/fonts/newsreader/face.css',
  '/trada/fonts/noto-sans-sc/face.css',
  '/trada/fonts/noto-serif-sc/face.css',
  '/trada/fonts/space-grotesk/face.css',
  '/trada/fonts/spline-sans-mono/face.css',
] as const

export function injectThemeBootHtml(html: string, appKey: AppKey, source = THEME_BOOT_SOURCE): string {
  if (!/<head(?:\s[^>]*)?>/i.test(html)) throw new Error(`Theme boot: ${appKey} HTML has no head`)
  if (/theme-boot\.[a-f0-9]+\.js/i.test(html)) throw new Error(`Theme boot: ${appKey} HTML already contains a boot script`)
  const fontLinks = SHARED_FONT_FACE_URLS.map((href) => `    <link rel="stylesheet" href="${href}">`).join('\n')
  let next = html.replace(
    /<head(?:\s[^>]*)?>/i,
    (head) => `${head}\n    <script src="${themeBootUrl(appKey, source)}"></script>\n${fontLinks}`,
  )
  const emptyRoot = /<div\s+id=["']root["']\s*><\/div>/i
  if (emptyRoot.test(next)) {
    next = next.replace(emptyRoot, `<div id="root">${buildStaticBootShellMarkup(appKey)}</div>`)
  }
  return next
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

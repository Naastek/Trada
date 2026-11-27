/* global self, Response, URL, fetch */

// Keep the fallback in the installed worker so it updates with the worker.
// No authenticated page, API response, or business asset enters Cache Storage.
const offlinePage = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <meta name="theme-color" content="#15241f">
  <title>Trada｜请重新联网</title>
  <style>
    :root { touch-action: manipulation; color-scheme: light dark; font-family: system-ui, sans-serif; color: #15241f; background: #f1f5ec; }
    body { min-height: 100dvh; display: grid; place-items: center; margin: 0; padding: env(safe-area-inset-top, 0px) env(safe-area-inset-right, 0px) env(safe-area-inset-bottom, 0px) env(safe-area-inset-left, 0px); }
    main { max-width: 28rem; padding: 1.5rem; }
    h1 { font-size: 1.5rem; margin-block: 0.5rem; }
    p { line-height: 1.6; margin: 0 0 1.25rem; }
    a { display: inline-flex; align-items: center; min-height: 44px; padding-inline: 1rem; border-radius: 0.5rem; color: #f1f5ec; background: #15241f; text-decoration: none; }
    a:focus-visible { outline: 2px solid #15241f; outline-offset: 4px; }
    @media (prefers-color-scheme: dark) {
      :root { color: #e8eee5; background: #181e1a; }
      a { color: #14241c; background: #9ec9b4; }
      a:focus-visible { outline-color: #9ec9b4; }
    }
  </style>
</head>
<body>
  <main>
    <strong>Trada</strong>
    <h1>请重新联网</h1>
    <p>暂时无法连接 Trada。查看业务资料和办理业务需要联网。</p>
    <a href="/trada/">重新连接</a>
  </main>
</body>
</html>`

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    if (self.registration?.navigationPreload) {
      await self.registration.navigationPreload.enable()
    }
    await self.clients.claim()
  })())
})

self.addEventListener('fetch', (event) => {
  const { request } = event
  if (request.method !== 'GET' || request.mode !== 'navigate') return

  const url = new URL(request.url)
  if (url.origin !== self.location.origin) return
  const segments = url.pathname.split('/')
  const isPage = segments[1] === 'trada' && (
    ['/trada/', '/trada/login'].includes(url.pathname) ||
    (segments.length >= 3 && /^[a-z][a-z0-9-]*$/.test(segments[2]) &&
      !segments.slice(2).some(segment => ['api', 'internal', 'assets'].includes(segment) || segment.includes('.')))
  )
  if (!isPage) return

  event.respondWith((async () => {
    try {
      const preloadResponse = await event.preloadResponse
      if (preloadResponse) return preloadResponse
      return await fetch(request)
    } catch {
      return new Response(offlinePage, {
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'self'",
        },
      })
    }
  })())
})

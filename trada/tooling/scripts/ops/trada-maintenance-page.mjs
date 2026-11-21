// 基于已确认的维护页预览，将资源随 Nginx 响应一并发送。
const page = `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <link rel="icon" type="image/svg+xml" href="data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAzMiAzMiI+CiAgPHJlY3Qgd2lkdGg9IjMyIiBoZWlnaHQ9IjMyIiByeD0iNyIgZmlsbD0iIzE1MjQxZiIvPgogIDxwYXRoIGQ9Ik04IDhoMTZ2NGgtNnYxM2gtNFYxMkg4eiIgZmlsbD0iI2YxZjVlYyIvPgo8L3N2Zz4K" />
    <title>系统维护中｜Trada</title>
    <style>
:root {
  --color-brand: #1c4a3f;
  --color-brand-strong: #15241f;
  --color-brand-contrast: #f7f7ef;
  --color-app-bg: #e8e4db;
  --color-text: #1c2a25;
  --color-heading: #1c2a25;
  --radius-sm: 6px;
  --trada-control-height: 40px;
  --font-display: "Newsreader", "Noto Serif SC", "Songti SC", "STSong", serif;
  --font-body: "Hanken Grotesk", "Noto Sans SC", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif;
}

* {
  box-sizing: border-box;
}

html,
body {
  margin: 0;
  min-height: 100%;
}

body {
  background: var(--color-app-bg);
  color: var(--color-text);
  font-family: var(--font-body);
  font-size: 14px;
  line-height: 1.5;
  -webkit-font-smoothing: antialiased;
  text-rendering: optimizeLegibility;
}

.maintenance-page {
  min-height: 100vh;
  min-height: 100dvh;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  align-content: center;
  justify-items: center;
  padding: 40px 24px clamp(56px, 11vh, 104px);
}

.maintenance-content {
  width: 100%;
  max-width: 400px;
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
}

.brand-lockup {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
}

.brand-mark {
  width: 28px;
  height: 28px;
  flex: 0 0 28px;
  display: block;
}

.brand-name {
  display: inline-block;
  font-size: 17px;
  font-weight: 700;
  line-height: 1;
  letter-spacing: 0.02em;
  text-indent: 0.02em;
  color: var(--color-brand-strong);
  transform: translateY(0.5px);
}

.accent-rule {
  width: 40px;
  height: 2px;
  margin-top: 26px;
  border-radius: 999px;
  background: var(--color-brand);
  opacity: 0.38;
}

h1 {
  margin: 22px 0 0;
  font-family: var(--font-display);
  font-size: 34px;
  font-weight: 600;
  line-height: 1.25;
  letter-spacing: 0.04em;
  text-indent: 0.04em;
  color: var(--color-heading);
}

.reload-button {
  margin-top: 32px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-height: var(--trada-control-height);
  padding: 0 20px 0 18px;
  border: 1px solid transparent;
  border-radius: var(--radius-sm);
  background: var(--color-brand);
  color: var(--color-brand-contrast);
  font-size: 14px;
  font-weight: 650;
  line-height: 1;
  text-decoration: none;
  white-space: nowrap;
  transition: background-color 140ms ease, transform 100ms ease;
}

.reload-button:hover {
  background: var(--color-brand-strong);
}

.reload-button:active {
  transform: translateY(1px);
}

.reload-button:focus-visible {
  outline: 2px solid var(--color-brand);
  outline-offset: 3px;
}

.reload-icon {
  width: 15px;
  height: 15px;
  flex: 0 0 15px;
  display: block;
}

.reload-button span {
  display: inline-block;
  line-height: 1;
  transform: translateY(-0.5px);
}

@media (prefers-reduced-motion: reduce) {
  .reload-button {
    transition: none;
  }

  .reload-button:active {
    transform: none;
  }
}

@media (max-width: 1023px), (pointer: coarse) {
  :root {
    --trada-control-height: 44px;
  }
}

@media (max-width: 600px) {
  .maintenance-page {
    padding: 32px 20px clamp(48px, 9vh, 84px);
  }

  .accent-rule {
    margin-top: 22px;
  }

  h1 {
    margin-top: 18px;
    font-size: 28px;
  }

  .reload-button {
    margin-top: 28px;
    padding: 0 22px 0 20px;
  }
}
</style>
  </head>
  <body>
    <main class="maintenance-page" aria-labelledby="maintenance-title">
      <div class="maintenance-content">
        <div class="brand-lockup">
          <svg class="brand-mark" viewBox="0 0 32 32" aria-hidden="true">
            <rect width="32" height="32" rx="7" fill="#15241f" />
            <path d="M8 8h16v4h-6v12h-4V12H8z" fill="#f1f5ec" />
          </svg>
          <span class="brand-name">Trada</span>
        </div>

        <span class="accent-rule" aria-hidden="true"></span>

        <h1 id="maintenance-title">系统维护中</h1>

        <a class="reload-button" href="">
          <svg class="reload-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8" />
            <path d="M21 3v5h-5" />
          </svg>
          <span>重新加载</span>
        </a>
      </div>
    </main>
  </body>
</html>`

export const maintenanceContentType = '"text/html; charset=utf-8"'
// Nginx versions with a 4 KiB config token buffer must fit the quoted body.
const compactPage = page.replace(/\n\s*/g, ' ')
  .replace(/<style>.*?<\/style>/, (style) => style.replace(/\s*([{}:;,])\s*/g, '$1').replace(/;}/g, '}'))
  .replace(/>\s+</g, '><')
const quotedPage = JSON.stringify(compactPage)
if (Buffer.byteLength(quotedPage) >= 4096) throw new Error('Trada maintenance HTML exceeds the Nginx config token limit')

export const maintenanceResponse = 'return 503 ' + quotedPage

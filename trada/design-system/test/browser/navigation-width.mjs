import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { createServer } from 'vite'
import { loadPlaywright, repoRoot } from './acceptance/runtime.mjs'

// 本用例只验证真实 CSS 与导航布局结构，不宣称登录态或业务流程验收。
const { chromium } = await loadPlaywright()
const output = await mkdtemp(resolve(tmpdir(), 'trada-nav-width-'))
const server = await createServer({ configFile: false, root: resolve(repoRoot, 'trada/design-system/test/browser'),
  esbuild: { jsx: 'automatic' }, optimizeDeps: { entries: ['navigation-width.html'] },
  envDir: output, cacheDir: resolve(output, 'cache'), logLevel: 'error',
  server: { host: '127.0.0.1', port: 0, fs: { allow: [repoRoot] } } })
let browser
let cases = 0
try {
  await server.listen()
  browser = await chromium.launch({ headless: true, ...(process.env.TRADA_CHROMIUM_PATH ? { executablePath: process.env.TRADA_CHROMIUM_PATH } : {}) })
  for (const app of ['stoka', 'platform', 'formdesk', 'seal', 'expenses', 'richer', 'folio', 'calculator', 'buttercheck', 'label']) {
    for (const [width, collapsed] of [[1366, false], [1366, true], [1024, false], [1023, false], [390, false]]) {
      const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: 'reduce' })
      const errors = []
      page.on('pageerror', error => { errors.push(error.message); console.error(error.message) })
      await page.goto(`${server.resolvedUrls.local[0]}navigation-width.html?app=${app}${collapsed ? '&collapsed' : ''}`)
      await page.locator('output').waitFor({ state: 'attached', timeout: 15000 })
      await page.evaluate(() => document.fonts.ready)
      if (width < 1024) {
        assert.equal(await page.locator(app === 'platform' ? '.passauth-sidebar-scroll-area' : '.sidebar').isVisible(), false)
        await page.locator('.mobile-menu-toggle').click()
      }
      if (width >= 1024) assert.equal(await page.locator(app === 'platform' ? '.passauth-sidebar-nav' : '.sidebar-navigation').evaluate(e => e.scrollWidth > e.clientWidth + 1), false, `${app}: navigation overflow`)
      const selector = width < 1024 ? '.mobile-menu button[data-index]' : app === 'platform' ? '.passauth-sidebar button[data-index]' : '.sidebar button[data-index]'
      const buttons = page.locator(selector)
      assert.ok(await buttons.count() > 0, `${app}: navigation items missing`)
      for (let i = 0; i < await buttons.count(); i++) {
        const button = buttons.nth(i)
        const measure = () => button.evaluate(e => {
          const r = e.getBoundingClientRect(), p = e.parentElement, pr = p.getBoundingClientRect(), s = getComputedStyle(p)
          const columns = s.display === 'grid' ? s.gridTemplateColumns.split(' ').map(parseFloat) : []
          const available = (columns.length > 1 ? columns[0] : pr.width - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight))
          return { width: r.width, available, overflow: e.scrollWidth > e.clientWidth + 1, focused: e.matches(':focus-visible') }
        })
        const baseline = await measure()
        const expected = app === 'stoka' && collapsed ? 40 : baseline.available
        assert.ok(Math.abs(baseline.width - expected) <= 1, `${app} ${width} collapsed=${collapsed} item=${i}: ${JSON.stringify(baseline)}`)
        assert.equal(baseline.overflow, false, `${app}: button overflow`)
        await button.hover()
        assert.equal((await measure()).width, baseline.width)
        await page.keyboard.press('Tab')
        await button.focus()
        assert.equal((await measure()).focused, true)
        assert.equal((await measure()).width, baseline.width)
        const box = await button.boundingBox()
        await page.mouse.click(box.x + box.width - 4, box.y + box.height / 2)
        assert.equal(await page.locator('output').getAttribute('data-clicked'), String(i))
      }
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false)
      assert.deepEqual(errors, [])
      await page.close()
      cases++
    }
    console.log(`${app}: 展开、收起、断点和手机布局通过`)
  }
  console.log(`导航布局通过：${cases} 个场景；每项覆盖选中/普通、悬停、焦点和右侧点击。`)
} finally {
  await browser?.close()
  await server.close()
}

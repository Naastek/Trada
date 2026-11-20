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
    const viewports = [[1366, false], [1366, true], [1024, false], [1023, false], [390, false]]
    if (app === 'label') viewports.push([320, false])
    for (const [width, collapsed] of viewports) {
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
        assert.ok(Math.abs(baseline.width - baseline.available) <= 1, `${app} ${width} collapsed=${collapsed} item=${i}: ${JSON.stringify(baseline)}`)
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
      if (collapsed) {
        const sidebar = page.locator(app === 'platform' ? '.passauth-sidebar' : '.sidebar')
        const trigger = sidebar.getByRole('button', { name: '切换软件' })
        for (const icon of [
          sidebar.getByRole('button', { name: '展开导航' }).locator('svg'),
          buttons.first().locator('svg'),
          trigger.locator('svg'),
          sidebar.getByRole('button', { name: '用户菜单' }).locator('.sidebar-user-menu__avatar'),
        ]) {
          const [rail, graphic] = await Promise.all([sidebar.boundingBox(), icon.boundingBox({ timeout: 2000 })])
          assert.ok(graphic && Math.abs(rail.x + rail.width / 2 - graphic.x - graphic.width / 2) <= 1,
            `${app}: collapsed sidebar icon must align with the sidebar center`)
        }
        await trigger.click()
        const option = page.getByRole('menuitem', { name: 'Stoka 计划' })
        await option.click()
        assert.equal(new URL(page.url()).hash, '#stoka')
        await trigger.press('ArrowDown')
        await page.waitForFunction(() => document.activeElement?.getAttribute('role') === 'menuitem')
        await page.keyboard.press('Escape')
        assert.equal(await trigger.getAttribute('aria-expanded'), 'false')
        assert.equal(await trigger.evaluate(element => document.activeElement === element), true)
      }
      if (app === 'stoka' && width >= 1024 && !collapsed) {
        const filter = page.getByRole('button', { name: '全部客户' })
        const content = page.getByRole('button', { name: '查看计划' })
        const [above, below, gap] = await Promise.all([
          filter.boundingBox(), content.boundingBox(),
          page.locator('.plan-order-workspace').evaluate(element => {
            const probe = document.createElement('div')
            probe.style.height = 'var(--panel-gap)'
            element.append(probe)
            const height = probe.getBoundingClientRect().height
            probe.remove()
            return height
          }),
        ])
        assert.ok(Math.abs(above.x - below.x) <= 1, 'Stoka filter and page content must share the same left edge')
        assert.ok(gap > 0 && Math.abs(below.y - above.y - above.height - gap) <= 1,
          'Stoka filter and page content must be separated by one panel gap')
      }
      if (app === 'label' && width === 320) {
        if (await page.locator('.mobile-menu').isVisible()) await page.locator('.mobile-menu-toggle').click()
        const refresh = page.getByRole('button', { name: '刷新主体和联系人资料' })
        const folio = page.getByRole('link', { name: '在 Folio 维护资料' })
        const group = await page.locator('.label-sample-actions').boundingBox()
        for (const action of [refresh, folio]) {
          const box = await action.boundingBox()
          assert.ok(box.x >= group.x && box.x + box.width <= Math.min(group.x + group.width, width) + 1,
            'Label catalog actions must stay within the editor and the narrow viewport')
        }
        await refresh.click()
        assert.equal(await page.locator('output').getAttribute('data-clicked'), 'refresh')
        await folio.click()
        assert.equal(new URL(page.url()).hash, '#folio')
      }
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false)
      assert.deepEqual(errors, [])
      await page.close()
      cases++
    }
    console.log(`${app}: 展开、收起、断点和手机布局通过`)
  }
  console.log(`布局通过：${cases} 个场景，含折叠态切换、Stoka 内容间距和 Label 窄屏动作。`)
} finally {
  await browser?.close()
  await server.close()
}

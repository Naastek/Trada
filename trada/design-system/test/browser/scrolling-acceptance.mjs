import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { freshOutput, loadPlaywright, provenance, repoRoot, sha256 } from './acceptance/runtime.mjs'

// Run only against an explicitly selected local stack and an already signed-in
// test account. No account creation, response mocks or persistent business writes.
assert.ok(process.env.TRADA_UI_ACCEPTANCE_BASE_URL, 'Supply the isolated local App base URL')
const base = new URL(process.env.TRADA_UI_ACCEPTANCE_BASE_URL)
assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(base.hostname), 'Use an isolated local acceptance stack')
assert.ok(process.env.TRADA_UI_ACCEPTANCE_STORAGE_STATE, 'Supply a local test account storage state')
const output = await freshOutput(process.env.TRADA_UI_ACCEPTANCE_OUTPUT)
const before = await provenance()
const focus = process.argv.includes('--focus')
const fixtures = process.env.TRADA_UI_ACCEPTANCE_FIXTURES ? JSON.parse(await readFile(process.env.TRADA_UI_ACCEPTANCE_FIXTURES, 'utf8')) : {}
const { chromium, packageVersion } = await loadPlaywright()
const manifest = JSON.parse(await readFile(resolve(repoRoot, 'trada/foundation/shared/src/app-manifest.json')))
const catalog = JSON.parse(await readFile(resolve(repoRoot, 'trada/design-system/catalog.json')))
const browser = await chromium.launch({ headless: true })
const context = await browser.newContext({ storageState: process.env.TRADA_UI_ACCEPTANCE_STORAGE_STATE })
const page = await context.newPage()
const records = [], errors = []
let failure = null
page.on('pageerror', error => errors.push({ url: page.url(), message: error.message }))

const geometry = () => ({
  url: location.href, title: document.title,
  overflow: document.documentElement.scrollWidth > innerWidth + 2,
  documentScroll: document.scrollingElement.scrollHeight > innerHeight + 2,
  native: [...document.querySelectorAll('*')].filter(element => {
    const style = getComputedStyle(element)
    return element.clientHeight > 0 && element.clientWidth > 0 && element.getBoundingClientRect().width > 0
      && ((element.scrollHeight > element.clientHeight + 3 && /auto|scroll/.test(style.overflowY))
        || (element.scrollWidth > element.clientWidth + 3 && /auto|scroll/.test(style.overflowX)))
      && !element.classList.contains('trada-scroll-area__viewport')
  }).map(element => ({ tag: element.tagName, className: String(element.className) })),
  hiddenTracks: [...document.querySelectorAll('.trada-scroll-area')].filter(area => {
    const viewport = area.querySelector(':scope > .trada-scroll-area__viewport')
    const vTrack = area.querySelector(':scope > .trada-scroll-area__track--vertical')
    const hTrack = area.querySelector(':scope > .trada-scroll-area__track--horizontal')
    if (!viewport || viewport.getBoundingClientRect().width <= 0 || viewport.getBoundingClientRect().height <= 0) return false
    const needsV = viewport.scrollHeight > viewport.clientHeight + 2
    const needsH = viewport.scrollWidth > viewport.clientWidth + 2
    return (needsV && (!vTrack || getComputedStyle(vTrack).display === 'none' || vTrack.dataset.scrollable !== 'true'))
      || (needsH && (!hTrack || getComputedStyle(hTrack).display === 'none' || hTrack.dataset.scrollable !== 'true'))
  }).map(area => String(area.className)),
  silentClips: [...document.querySelectorAll('.modal-panel, .mobile-menu')].filter(container => {
    const rect = container.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return false
    const viewport = container.querySelector('.trada-scroll-area__viewport')
    if (!viewport) return container.scrollHeight > container.clientHeight + 2 && getComputedStyle(container).overflowY === 'hidden'
    return viewport.clientHeight > container.clientHeight + 2
  }).map(container => String(container.className)),
  sidebarTrackIssues: (() => {
    const sidebar = document.querySelector('.sidebar')
    const track = sidebar?.querySelector('.sidebar-navigation > .trada-scroll-area__track--vertical[data-scrollable="true"]')
    if (!sidebar || !track || sidebar.getBoundingClientRect().width <= 0) return []
    const sRect = sidebar.getBoundingClientRect(), tRect = track.getBoundingClientRect()
    const issues = []
    if (sRect.right - tRect.right > 4) issues.push(`inset:${Math.round(sRect.right - tRect.right)}`)
    for (const card of sidebar.querySelectorAll('.sidebar-nav-group, .sidebar-folio-group')) {
      const cRect = card.getBoundingClientRect()
      if (cRect.width > 0 && cRect.right > tRect.left + 1) issues.push(`overlap:${Math.round(cRect.right - tRect.left)}`)
    }
    return issues
  })(),
})

try {
  for (const app of manifest.apps.filter(app => app.runtimeEnabled)) {
    if (focus && !['formdesk', 'stoka', 'richer'].includes(app.key)) continue
    const scenes = [{ id: `${app.key}.default`, urlState: '' }, ...(!focus ? catalog.appBaselines.find(item => item.app === app.key).pages.filter(item => !item.id.endsWith('.login')) : [])]
    if (focus && app.key === 'richer') scenes.push(catalog.appBaselines.find(item => item.app === app.key).pages.find(item => item.id === 'richer-business-current'))
    if (!focus) for (const [id, fixture] of Object.entries(fixtures)) if (fixture.app === app.key && !scenes.some(scene => scene.id === id)) scenes.push({ id, urlState: fixture.state })
    if (!focus && app.key === 'folio') for (const kind of ['groups', 'entities', 'products', 'skus', 'locations']) scenes.push({ id: `folio-${kind}`, urlState: `view=${kind}`, expectedParams: { view: kind } })
    for (const scene of scenes) {
      const fixture = fixtures[scene.id]
      if (scene.urlState.includes(':') && !fixture) {
        records.push({ app: app.key, scene: scene.id, status: 'skipped', reason: 'Parameterized scene requires an explicit real fixture and target assertion' })
        continue
      }
      const state = fixture?.state ?? (scene.urlState.startsWith('#') ? scene.urlState : `?${scene.urlState}`)
      assert.ok(!state || state.startsWith('?') || state.startsWith('#'), `${scene.id}: fixture must remain inside the selected App`)
      if (fixture) {
        assert.ok(fixture.target, `${scene.id}: fixture needs a target selector`)
        assert.ok(!/:[A-Za-z_]\w*/.test(state), `${scene.id}: fixture still has unresolved parameters`)
        const supplied = new URL(`${app.publicBasePath}${state}`, base)
        for (const [key, value] of new URLSearchParams(scene.urlState)) if (value.startsWith(':')) {
          assert.ok(fixture.expectedParams?.[key], `${scene.id}: fixture needs expected identity/state for ${key}`)
          assert.equal(supplied.searchParams.get(key), fixture.expectedParams[key], `${scene.id}: missing fixture parameter ${key}`)
        }
      }
      const variants = [['desktop', 1440, 900], ['narrow', 390, 844], ...(scene.id === 'richer-business-current' ? [['compact', 360, 740]] : []), ...(scene.id === 'seal-workbench' && fixture ? [['short', 1440, 400]] : [])]
      for (const [size, width, height] of variants) {
        await page.setViewportSize({ width, height })
        await page.goto(new URL(`${app.publicBasePath}${state}`, base).href)
        await page.locator('main').waitFor()
        await page.waitForFunction(() => !/(读取页面中|读取数据中|正在加载|载入中)/.test(document.body.innerText))
        await page.waitForFunction(() => ![...document.querySelectorAll('.loading-state')].some(element => element.getClientRects().length))
        for (const [key, value] of Object.entries(scene.expectedParams ?? {})) assert.equal(new URL(page.url()).searchParams.get(key), value, `${scene.id}: literal route remains selected`)
        assert.equal(await page.getByLabel('用户名', { exact: true }).count(), 0, 'Acceptance session must remain signed in')
        if (fixture) {
          await page.locator(fixture.target).waitFor({ state: 'visible' })
          for (const [key, value] of Object.entries(fixture.expectedParams ?? {})) assert.equal(new URL(page.url()).searchParams.get(key), value, `${scene.id}: actual object identity`)
          if (fixture.text) await page.locator(fixture.target).getByText(fixture.text, { exact: true }).first().waitFor()
        }
        if (app.key === 'expenses' && fixture?.expectedParams?.batch) {
          await page.locator('.workbench-queue__item').first().click()
          await page.getByRole('img', { name: /发票预览：/ }).waitFor()
        }
        const record = { app: app.key, scene: scene.id, size, status: 'checking', coverage: fixture ? 'fixture target verified' : 'literal route', ...await page.evaluate(geometry), menus: [] }
        records.push(record)
        if (!focus) assert.equal(record.overflow, false, `${scene.id}: document overflows`)
        if (!focus) assert.equal(record.documentScroll, false, `${scene.id}: unowned document scrolling`)
        if (!focus) assert.deepEqual(record.native, [], `${scene.id}: unowned native scrolling`)
        if (!focus) assert.deepEqual(record.hiddenTracks, [], `${scene.id}: scrollable area hides its scrollbar track`)
        if (!focus) assert.deepEqual(record.silentClips, [], `${scene.id}: container silently clips scrollable content`)
        if (!focus) assert.deepEqual(record.sidebarTrackIssues, [], `${scene.id}: sidebar scrollbar inset or overlaps nav groups`)
        const dialogs = page.locator('[aria-modal="true"]:visible')
        const scope = await dialogs.count() ? dialogs.last() : page
        const triggers = scope.getByRole('combobox').filter({ visible: true })
        for (let index = 0; index < (focus ? 0 : Math.min(3, await triggers.count())); index++) {
          const trigger = triggers.nth(index)
          if (!await trigger.isEnabled()) continue
          await trigger.click()
          const menu = page.locator('.trada-floating-layer[data-state="open"] .choice-select-menu')
          if (!await menu.count()) { await page.keyboard.press('Escape'); continue }
          const options = menu.locator('[role="option"]:enabled, .choice-select-menu__options [role="checkbox"]:not([aria-disabled="true"])')
          const count = await options.count()
          if (count) {
            await options.first().focus()
            await page.keyboard.press('End')
            if (await menu.locator('.choice-select-menu__create-button:enabled').count()) await page.keyboard.press('ArrowUp')
            const result = await options.last().evaluate(element => {
              const viewport = element.closest('.trada-scroll-area__viewport')
              const option = element.getBoundingClientRect(), box = viewport.getBoundingClientRect()
              return { focused: document.activeElement === element, visible: option.top >= box.top - 1 && option.bottom <= box.bottom + 1,
                scrollTop: viewport.scrollTop, height: viewport.clientHeight, scrollHeight: viewport.scrollHeight }
            })
            assert.equal(result.focused, true, `${scene.id}: End must focus last option`)
            assert.equal(result.visible, true, `${scene.id}: focused option must be visible`)
            record.menus.push({ count, ...result })
          }
          const search = menu.getByRole('searchbox')
          if (await search.count()) {
            const searchFits = await search.evaluate(element => {
              const field = element.closest('.trada-search-field').getBoundingClientRect()
              const viewport = element.closest('.trada-floating-surface__viewport').getBoundingClientRect()
              return field.left >= viewport.left - 1 && field.right <= viewport.right + 1
            })
            assert.equal(searchFits, true, `${scene.id}: search field must fit the dropdown viewport`)
            await search.fill('QA-没有匹配的选项')
            await menu.getByText('没有匹配选项', { exact: true }).waitFor()
            await menu.getByRole('button', { name: /清除搜索/ }).click()
            assert.equal(await search.inputValue(), '')
          }
          await page.keyboard.press('Escape')
          await menu.waitFor({ state: 'hidden' })
        }
        if (scene.id === 'formdesk.default' && size === 'desktop') {
          await page.locator('[data-preview-editable="batch"]').first().click()
          const editor = page.getByRole('textbox', { name: /快速填写-.*批次/ })
          const original = await editor.inputValue()
          await editor.fill(Array.from({ length: 20 }, (_, index) => `QA-BATCH-${index}`).join('\n'))
          await editor.hover()
          const root = editor.locator('..'), track = root.locator(':scope > .trada-scroll-area__track--vertical')
          const box = await track.boundingBox(), thumb = await track.locator('.trada-scroll-area__thumb').boundingBox()
          assert.ok(box && thumb, 'Real paper editor must expose its scrollbar')
          const below = box.y + box.height > thumb.y + thumb.height + 2
          assert.ok(below || thumb.y > box.y + 2, 'Long paper text must provide clickable track space')
          await page.mouse.click(box.x + box.width / 2, below ? box.y + box.height - 1 : box.y + 1)
          const stillEditing = await editor.count() === 1 && await editor.evaluate(element => document.activeElement === element)
          record.paperTrack = { stillEditing }
          assert.equal(stillEditing, true, 'Scrolling a paper textarea must retain focus and editing state')
          assert.equal(await root.locator('[role="scrollbar"][tabindex="0"]').count(), 0, 'Textarea uses its own keyboard navigation')
          await editor.fill(original)
          await page.keyboard.press('Tab')
        }
        if (scene.id === 'stoka.default' && size === 'narrow') {
          const viewport = page.locator('.app-shell__main-viewport')
          await viewport.hover({ position: { x: 200, y: 450 } })
          await page.mouse.wheel(0, 850)
          await page.waitForFunction(() => document.querySelector('.app-shell__main-viewport').scrollTop > 0)
          record.sticky = await page.evaluate(() => {
            const viewport = document.querySelector('.app-shell__main-viewport').getBoundingClientRect()
            const toolbar = document.querySelector('.stoka-plan-toolbar').getBoundingClientRect()
            const tabs = document.querySelector('.trada-workspace-tabs__bar').getBoundingClientRect()
            return { topGap: toolbar.top - viewport.top, overlap: toolbar.bottom - tabs.top }
          })
          assert.ok(record.sticky.topGap >= 0 && record.sticky.topGap <= 10, 'Toolbar sticks to its actual main viewport')
          assert.ok(record.sticky.overlap <= 1, 'Planning tools must not cover workspace tabs')
        }
        if (scene.id === 'richer-business-current' && fixture) {
          const tabs = page.getByRole('tablist', { name: '业务详情', exact: true })
          await tabs.scrollIntoViewIfNeeded()
          record.detailTabs = await tabs.evaluate(element => ({ wrap: getComputedStyle(element).flexWrap,
            rows: [...new Set([...element.querySelectorAll('[role="tab"]')].map(tab => Math.round(tab.getBoundingClientRect().top)))].length }))
          assert.equal(record.detailTabs.wrap, 'nowrap', 'Business detail tabs retain one horizontal row')
          assert.equal(record.detailTabs.rows, 1, 'Business detail tabs must not wrap')
        }
        if (scene.id === 'seal-workbench' && fixture) {
          const toolbar = page.locator('.pdf-workspace-toolbar-scroll-area')
          record.pdfToolbar = await toolbar.evaluate(element => {
            const root = element.getBoundingClientRect(), viewport = element.querySelector('.trada-scroll-area__viewport').getBoundingClientRect(), workspace = element.closest('.pdf-workspace').getBoundingClientRect()
            return { inside: root.top >= workspace.top && root.bottom <= workspace.bottom + 1 && root.right <= workspace.right + 1, heightDifference: Math.abs(root.height - viewport.height) }
          })
          assert.equal(record.pdfToolbar.inside, true, 'PDF tools remain anchored to the PDF workspace')
          assert.ok(record.pdfToolbar.heightDifference <= 3, 'PDF scrollbar root matches the actual viewport')
        }
        if (app.key === 'expenses' && fixture?.expectedParams?.batch) {
          await page.getByRole('button', { name: /放大查看：/ }).click()
          const preview = page.getByRole('img', { name: /放大发票预览：/ })
          await preview.waitFor()
          await preview.evaluate(element => element.decode())
          assert.equal(await preview.evaluate(element => element.complete && element.naturalWidth > 0), true, 'Real PDF preview loads')
          assert.deepEqual((await page.evaluate(geometry)).native, [], 'PDF dialog uses shared scrolling')
          await page.screenshot({ path: resolve(output, `${scene.id}-${size}-pdf.png`) })
          await page.getByRole('button', { name: '关闭弹窗', exact: true }).click()
          await page.getByRole('dialog').waitFor({ state: 'hidden' })
          await page.locator('.workbench-queue__row').first().click({ button: 'right' })
          const menu = page.getByRole('menu', { name: /操作发票/ })
          await menu.waitFor()
          await menu.getByRole('menuitemradio').first().focus()
          await page.keyboard.press('End')
          assert.equal(await menu.getByRole('menuitem', { name: '删除所选项目', exact: true }).evaluate(element => document.activeElement === element), true, 'Category menu End focuses its final action')
          assert.deepEqual((await page.evaluate(geometry)).native, [], 'Category menu uses shared scrolling')
          await page.keyboard.press('Escape')
          await menu.waitFor({ state: 'hidden' })
        }
        const toggle = page.locator('.mobile-menu-toggle:visible')
        if (size === 'narrow' && await toggle.count() && !await page.locator('[aria-modal="true"]:visible').count()) {
          await toggle.click()
          assert.deepEqual((await page.evaluate(geometry)).native, [], `${scene.id}: mobile menu native scrolling`)
          await page.screenshot({ path: resolve(output, `${scene.id}-${size}-menu.png`) })
          await toggle.click()
        }
        await page.screenshot({ path: resolve(output, `${scene.id}-${size}.png`) })
        record.status = 'passed'
      }
    }
    console.log(`${app.key}: page, menu and scrollbar checks complete`)
  }
  assert.deepEqual(errors, [], 'No application runtime errors')
} catch (error) {
  failure = String(error)
  const active = records.findLast(record => record.status === 'checking')
  if (active) { active.status = 'failed'; active.failure = failure }
  throw error
} finally {
  await browser.close()
  const after = await provenance()
  await writeFile(resolve(output, 'report.json'), JSON.stringify({ passed: !failure && before.runnableInputSha256 === after.runnableInputSha256, failure: failure ?? (before.runnableInputSha256 !== after.runnableInputSha256 ? 'Acceptance inputs changed' : null), before, after, scope: focus ? 'FormDesk track focus, Stoka sticky and supplied Richer detail tab regressions only' : 'All runtime App literal and supplied fixture scenes', skipped: records.filter(item => item.status === 'skipped'), unchangedInputs: before.runnableInputSha256 === after.runnableInputSha256,
    playwrightVersion: packageVersion, fixtureSha256: sha256(JSON.stringify(fixtures)), records, errors }, null, 2))
  assert.equal(before.runnableInputSha256, after.runnableInputSha256, 'Acceptance inputs changed during the run')
  console.log(`Evidence: ${output}`)
}

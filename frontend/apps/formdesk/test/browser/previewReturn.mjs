#!/usr/bin/env node
/* global document, window, requestAnimationFrame, performance */
// Run with Node >=22: node --import tsx <this-file> --url http://127.0.0.1:5174
//   --output <new-directory> --playwright-module <installed-playwright-module>
// The parent owns the real development servers. This runner never starts one.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath, pathToFileURL, URL } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../..')
const resourceNames = ['customers', 'serviceCompanies', 'upstreamCompanies', 'products', 'contracts', 'warehouses']
let initializationStage = 'arguments'

function argumentsForRun() {
  const options = {}
  for (let i = 2; i < process.argv.length; i += 1) {
    const name = process.argv[i]
    if (name === '--help') return { help: true }
    assert(['--url', '--backend-url', '--output', '--playwright-module'].includes(name), 'Unknown CLI option')
    assert(process.argv[i + 1] && !process.argv[i + 1].startsWith('--'), 'Missing CLI option value')
    options[name.slice(2)] = process.argv[++i]
  }
  assert(options.url && options.output, '--url and --output are required')
  return options
}

function loopbackUrl(value) {
  const url = new URL(value)
  assert(['http:', 'https:'].includes(url.protocol), 'Only HTTP(S) loopback URLs are allowed')
  assert(['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname), 'Only literal loopback hosts are allowed')
  assert(!url.username && !url.password, 'Credentials in URLs are forbidden')
  assert(!url.search && !url.hash, 'Service URL must not contain query or hash')
  return url
}

async function inputFingerprint() {
  const sourcePaths = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '--',
    'frontend/apps/formdesk/src', 'frontend/apps/formdesk/shared',
    'frontend/apps/formdesk/test/fixtures', 'frontend/apps/formdesk/test/browser'], { cwd: root, encoding: 'utf8' })
    .trim().split('\n').filter(path => /\.(?:ts|tsx|css|mjs|json)$/.test(path)).sort()
  const hash = createHash('sha256')
  for (const path of sourcePaths) {
    hash.update(path).update('\0').update(await readFile(resolve(root, path))).update('\0')
  }
  return hash.digest('hex')
}

function safeError(error) {
  // Assertion labels are authored here; arbitrary browser/server error messages
  // may include private data, so report only their class and first code line.
  return { name: error?.name || 'Error', check: error?.operator || null,
    label: error?.code === 'ERR_ASSERTION' ? String(error.message).split('\n')[0].slice(0, 180) : 'Runner or browser operation failed' }
}

async function probe(browser, url, expectedStatus = 200) {
  // Only retry these read-only health probes. User actions and writes never retry.
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const context = await browser.newContext({ serviceWorkers: 'block' })
    try {
      // APIRequest performs no script execution. Redirects are disabled so a
      // local endpoint cannot move this read probe to any remote destination.
      const response = await context.request.get(url.href, { timeout: 10000, maxRedirects: 0 })
      if (expectedStatus === 401 && response?.status() === 401) {
        const body = await response.json()
        if (body && typeof body.message === 'string') return { passed: true, status: 401, jsonError: true, attempts: attempt,
          proof: 'Real unauthenticated backend bootstrap gate; not a proof of authenticated RBAC' }
      } else if (expectedStatus === 200 && response?.ok()) {
        return { passed: true, status: response.status(), attempts: attempt }
      }
    } catch { /* The second and final probe records unavailable service as T6. */ }
    finally { await context.close() }
  }
  return { passed: false, blocker: 'T6', attempts: 2 }
}

async function settle(page) {
  return page.evaluate(async () => {
    await document.fonts.ready
    const started = performance.now()
    const animations = document.getAnimations().filter(animation => animation.playState !== 'finished'
      && animation.effect?.getComputedTiming().iterations !== Infinity)
    const animationDurationsMs = animations.map(animation => animation.effect?.getComputedTiming().activeDuration ?? 0)
    await Promise.all(animations.map(animation => animation.finished.catch(() => undefined)))
    // Require three consecutive rendered frames with the same geometry. This is
    // condition-based layout stabilization, not a fixed wall-clock sleep.
    let previous = ''
    let stableFrames = 0
    let frames = 0
    while (stableFrames < 3) {
      await new Promise(requestAnimationFrame)
      const current = JSON.stringify([...document.querySelectorAll('.paper-sheet, .document-preview-modal__dialog')]
        .map(element => {
          const rect = element.getBoundingClientRect()
          return [rect.x, rect.y, rect.width, rect.height].map(value => Math.round(value * 100) / 100)
        }))
      stableFrames = current === previous ? stableFrames + 1 : 0
      previous = current
      frames += 1
      if (performance.now() - started > 5000) throw new Error('Geometry did not stabilize')
    }
    return { waitedMs: Math.round((performance.now() - started) * 100) / 100,
      animationCount: animations.length, animationDurationsMs, stableFrames, frames,
      fonts: document.fonts.status, reducedMotion: window.matchMedia('(prefers-reduced-motion: reduce)').matches }
  })
}

async function scrollState(page) {
  return page.evaluate(() => [...document.querySelectorAll('*')]
    .map((element, index) => ({ element, index }))
    .filter(({ element }) => element === document.scrollingElement
      || (element.scrollHeight > element.clientHeight + 1 && /auto|scroll/.test(window.getComputedStyle(element).overflowY)))
    .map(({ element, index }) => ({ index, tag: element.tagName, top: element.scrollTop, left: element.scrollLeft })))
}

function assertRestoredScroll(before, after) {
  for (const prior of before) {
    const current = after.find(item => item.index === prior.index && item.tag === prior.tag)
    assert(current && Math.abs(current.top - prior.top) <= 2 && Math.abs(current.left - prior.left) <= 2,
      'Original scroll container position must be restored within 2 CSS pixels')
  }
}

async function sheetGeometry(page, selector) {
  return page.locator(selector).evaluateAll(elements => elements.map(element => {
    const rect = element.getBoundingClientRect()
    const style = window.getComputedStyle(element)
    return { side: element.getAttribute('data-export-sheet'), x: rect.x, y: rect.y, width: rect.width, height: rect.height,
      nativeWidth: parseFloat(style.width), nativeHeight: parseFloat(style.height),
      clientWidth: element.clientWidth, clientHeight: element.clientHeight,
      scrollWidth: element.scrollWidth, scrollHeight: element.scrollHeight,
      overflowX: style.overflowX, overflowY: style.overflowY }
  }))
}

function assertA4(sheet) {
  assert(sheet.width > 0 && sheet.height > 0, 'Sheet must have real rendered dimensions')
  assert(Math.abs(sheet.width / sheet.height - 297 / 210) < 0.015, 'Rendered sheet must keep landscape A4 ratio')
  assert(Math.abs(sheet.nativeWidth - 1080) <= 1, 'A4 native width must remain 1080 CSS pixels')
  assert(Math.abs(sheet.nativeHeight - 1080 * 210 / 297) <= 1, 'A4 native height must keep its existing contract')
  assert(sheet.scrollWidth <= sheet.clientWidth + 2 && sheet.scrollHeight <= sheet.clientHeight + 2,
    'A4 content must fit the actual page box without hidden overflow')
}

async function installRoutes(context, base, fixture, mode, log) {
  await context.route('**/*', async route => {
    const request = route.request()
    const url = new URL(request.url())
    if (mode === '401' && request.isNavigationRequest() && url.pathname === '/trada/login'
      && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) {
      // Observe the application's real redirect, then stop at the login-service
      // boundary. This synthetic marker does not claim to test PassAuth itself.
      log.expectedLoginBlocks += 1
      await route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8',
        body: '<!doctype html><meta charset="utf-8"><h1>验收已截住统一登录跳转</h1>' })
      return
    }
    if (url.origin !== base.origin) {
      log.blockedRemote += 1
      await route.abort('blockedbyclient')
      return
    }
    const api = /^\/api(?:\/|$)/.test(url.pathname) || /^\/trada\/[^/]+\/api(?:\/|$)/.test(url.pathname)
    if (!api) { await route.continue(); return }
    const method = request.method()
    const key = `${method} ${url.pathname}`
    log.requests[key] = (log.requests[key] || 0) + 1
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
    if (method !== 'GET') {
      // No unknown write is sent to the real backend or retried. A write makes
      // the run fail; there is no synthetic success response.
      log.blockedWrites += 1
      await json({ message: '验收阻止了未授权写入' }, 409)
      return
    }
    if (url.pathname === '/trada/passauth/api/passauth/readonly-preview') {
      const user = fixture.bootstrap.currentUser
      await json({ actor: { accountId: user.id, username: user.username, displayName: user.name },
        context: null, pending: false, canStart: false, invalid: false, accounts: [], modules: ['formdesk'], error: '' })
      return
    }
    if (url.pathname === '/trada/folio/api/deletion-notices' && url.searchParams.get('app') === 'formdesk') {
      // Exact DeletionNoticeFeed DTO from @trada/ui/deletionNotices.
      await json({ notices: [], canRestore: false })
      return
    }
    if (url.pathname === '/trada/formdesk/api/bootstrap') {
      log.bootstrapReads += 1
      if (mode === '401' || mode === '403') {
        await json({ message: mode === '401' ? '验收会话已失效' : '验收账号没有制单权限' }, Number(mode))
      } else {
        await json(fixture.bootstrap)
      }
      return
    }
    if (url.pathname === '/trada/formdesk/api/master-data-preferences') {
      await json({ hiddenKeys: Object.fromEntries(resourceNames.map(name => [name, []])) }); return
    }
    if (url.pathname === '/trada/formdesk/api/folio-catalog') {
      await json({ records: [], boundRecordIds: [], bindings: [] }); return
    }
    if (url.pathname === '/trada/formdesk/api/me') { await json({ user: fixture.bootstrap.currentUser }); return }
    if (url.pathname === '/trada/passauth/api/auth/me') { await json({ account: { id: fixture.bootstrap.currentUser.id } }); return }
    log.unexpectedReads += 1
    await json({ message: '验收未定义此读取' }, 404)
  })
  if (typeof context.routeWebSocket === 'function') {
    await context.routeWebSocket('**/*', socket => {
      if (new URL(socket.url()).origin.replace(/^ws/, 'http') === base.origin) socket.connectToServer()
      else { log.blockedRemote += 1; socket.close() }
    })
  }
}

async function returnFromPreview(page, side, editor, values, evidence) {
  evidence.stage = 'open'
  const label = side === 'pickup' ? '放大提货单预览' : '放大送货单预览'
  const trigger = page.getByRole('button', { name: label, exact: true })
  // Center the editor explicitly: scrollIntoViewIfNeeded may leave its border
  // one pixel outside a padded desktop scroller, which is not a valid setup
  // for the strict full-visibility precondition below.
  await editor.evaluate(element => element.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' }))
  await editor.focus()
  await settle(page)
  const before = await scrollState(page)
  evidence.scrollBefore = before
  evidence.editorBefore = await editor.evaluate(element => {
    const rect = element.getBoundingClientRect()
    return { top: rect.top, bottom: rect.bottom, height: rect.height, viewportHeight: window.innerHeight }
  })
  assert(evidence.editorBefore.top >= 0 && evidence.editorBefore.bottom <= evidence.editorBefore.viewportHeight,
    'Original editing control must be visible before leaving for the preview trigger')
  assert(await editor.evaluate(element => element === document.activeElement), 'Editing control must own focus before opening preview')
  // This case explicitly leaves the editing viewport. A small scroll that
  // keeps the active editor fully visible belongs to the separate "continue
  // editing" capture contract and must not be confused with this trip.
  await trigger.evaluate(element => element.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' }))
  const tripSettled = await settle(page)
  const editorDuringTrip = await editor.evaluate(element => {
    const rect = element.getBoundingClientRect()
    return { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right,
      width: rect.width, height: rect.height, viewportHeight: window.innerHeight, viewportWidth: window.innerWidth }
  })
  const triggerDuringTrip = await trigger.evaluate(element => {
    const rect = element.getBoundingClientRect()
    return { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right, width: rect.width, height: rect.height }
  })
  evidence.previewTrip = { settled: tripSettled, editor: editorDuringTrip, trigger: triggerDuringTrip }
  assert(editorDuringTrip.top < 0 || editorDuringTrip.bottom > editorDuringTrip.viewportHeight
    || editorDuringTrip.left < 0 || editorDuringTrip.right > editorDuringTrip.viewportWidth,
  'Preview trip must leave the original editor no longer fully visible')
  const began = await page.evaluate(() => performance.now())
  await trigger.click()
  const dialog = page.getByRole('dialog', { name: side === 'pickup' ? '提货单放大审阅' : '送货单放大审阅', exact: true })
  await dialog.waitFor({ state: 'visible' })
  const firstFeedbackMs = await page.evaluate(start => performance.now() - start, began)
  evidence.firstFeedbackMs = firstFeedbackMs
  const openSettled = await settle(page)
  const enlarged = await sheetGeometry(page, '.document-preview-modal .paper-sheet')
  Object.assign(evidence, { stage: 'expanded-geometry', openSettled, enlarged })
  assert.equal(enlarged.length, 1, 'Expanded review must render only the requested A4 page')
  assert.equal(enlarged[0].side, side, 'Expanded review must use the requested document side')
  assertA4(enlarged[0])
  const closedAt = await page.evaluate(() => performance.now())
  await page.getByRole('button', { name: '关闭放大预览', exact: true }).click()
  await dialog.waitFor({ state: 'detached' })
  const returnFeedbackMs = await page.evaluate(start => performance.now() - start, closedAt)
  const closeSettled = await settle(page)
  Object.assign(evidence, { stage: 'restore', returnFeedbackMs, closeSettled })
  assert(await editor.evaluate(element => element === document.activeElement), 'Return must restore the previous editing control focus')
  const after = await scrollState(page)
  evidence.scrollAfter = after
  assertRestoredScroll(before, after)
  evidence.editorAfter = await editor.evaluate(element => {
    const rect = element.getBoundingClientRect()
    return { top: rect.top, bottom: rect.bottom, height: rect.height, viewportHeight: window.innerHeight }
  })
  assert(Math.abs(evidence.editorAfter.top - evidence.editorBefore.top) <= 2,
    'Return must restore the editing viewport rather than leave it at the preview')
  assert.equal(await page.getByRole('textbox', { name: '原文识别', exact: true }).inputValue(), values.raw, 'Raw input must survive preview return exactly')
  assert.equal(await page.getByLabel('收货人', { exact: true }).inputValue(), '', 'Intentional blank must remain empty')
  for (const [field, value] of Object.entries(values.numbers)) {
    assert.equal(await page.getByLabel(field, { exact: true }).inputValue(), value, 'Quantity format must survive preview return exactly')
  }
  Object.assign(evidence, { stage: 'complete', restoredFocus: await editor.getAttribute('aria-label') })
}

async function runCase(browser, base, fixture, viewport, reducedMotion, mode) {
  const log = { requests: {}, bootstrapReads: 0, blockedRemote: 0, expectedLoginBlocks: 0,
    blockedWrites: 0, unexpectedReads: 0, consoleErrors: 0, pageErrors: 0 }
  const context = await browser.newContext({ viewport, reducedMotion, serviceWorkers: 'block', acceptDownloads: false })
  const result = { id: `${viewport.width}-${reducedMotion}-${mode}`, viewport, reducedMotion, mode,
    stage: 'navigation', passed: false, log, closed: false }
  try {
    await installRoutes(context, base, fixture, mode, log)
    const page = await context.newPage()
    page.setDefaultTimeout(10000)
    page.on('console', message => { if (message.type() === 'error') log.consoleErrors += 1 })
    page.on('pageerror', () => { log.pageErrors += 1 })
    page.on('dialog', dialog => { void dialog.dismiss() })
    const url = new URL(base.href)
    url.hash = 'draft'
    if (mode === 'readonly') url.searchParams.set('previewUser', fixture.bootstrap.currentUser.id)
    const began = process.hrtime.bigint()
    await page.goto(url.href, { waitUntil: 'domcontentloaded' })
    result.stage = 'initial-ui'
    if (mode === '401') {
      await page.getByRole('heading', { name: '验收已截住统一登录跳转', exact: true }).waitFor({ state: 'visible' })
      result.firstFeedbackMs = Number(process.hrtime.bigint() - began) / 1e6
      result.stage = 'authentication-redirect'
      assert(log.expectedLoginBlocks > 0, '401 must request the expected loopback unified login entry')
      assert.equal(await page.locator('.draft-layout').count(), 0, '401 must not expose a working draft')
      result.feedback = 'Real application redirected after synthetic bootstrap 401; login service stopped at a synthetic boundary marker'
    } else if (mode === '403') {
      await page.getByRole('heading', { name: '尚未开通 FormDesk 访问权限', exact: true }).waitFor({ state: 'visible' })
      result.firstFeedbackMs = Number(process.hrtime.bigint() - began) / 1e6
      result.stage = 'access-denied'
      await page.getByText('验收账号没有制单权限', { exact: true }).waitFor({ state: 'visible' })
      assert.equal(await page.locator('.draft-layout').count(), 0, '403 must not expose a working draft')
      result.feedback = 'Access denial rendered from synthetic bootstrap 403'
    } else {
      const raw = page.getByRole('textbox', { name: '原文识别', exact: true })
      await raw.waitFor({ state: 'visible' })
      result.firstFeedbackMs = Number(process.hrtime.bigint() - began) / 1e6
      result.stage = 'inline-geometry'
      result.initialLayout = await settle(page)
      const pages = await sheetGeometry(page, '.draft-preview .paper-sheet')
      result.pagination = { pages, count: pages.length, basis: 'Rendered CSS geometry; landscape A4, one synthetic vehicle' }
      assert.equal(pages.length, 2, 'Single-vehicle inline preview must contain one pickup and one delivery page')
      pages.forEach(assertA4)
      assert.deepEqual(pages.map(sheet => sheet.side), ['pickup', 'delivery'], 'Inline A4 order must remain pickup then delivery')
      // Existing App.css narrows the native gap at max-width:1023px. Assert
      // that explicit breakpoint contract as well as the rendered geometry.
      const expectedNativeGap = viewport.width <= 1023 ? 14 : 24
      const computedNativeGap = await page.locator('.draft-preview .dual-sheet-stage')
        .evaluate(element => parseFloat(window.getComputedStyle(element).rowGap))
      const expectedGap = expectedNativeGap * pages[0].width / pages[0].nativeWidth
      const measuredGap = pages[1].y - pages[0].y - pages[0].height
      Object.assign(result.pagination, { measuredGap, expectedGap, expectedNativeGap, computedNativeGap })
      assert.equal(computedNativeGap, expectedNativeGap, 'Computed native page gap must follow the existing max-width:1023px breakpoint')
      assert(Math.abs(measuredGap - expectedGap) <= 2, 'Real page geometry must have the correct non-overlapping scaled page gap')
      if (mode === 'readonly') {
        result.stage = 'readonly-review'
        assert.equal(await page.locator('.document-frame button[data-preview-editable]').count(), 0, 'Read-only inline paper must expose static values without quick-edit buttons')
        assert(await raw.evaluate(element => element.readOnly), 'Read-only entry must keep raw input read-only')
        assert.equal(await page.getByRole('button', { name: '识别填入', exact: true }).count(), 0, 'Read-only entry must not allow recognition writes')
        const exporting = page.getByRole('button', { name: '制单导出', exact: true })
        assert(await exporting.count() === 0 || await exporting.isDisabled(), 'Read-only entry must not enable export')
        await page.getByRole('button', { name: '放大提货单预览', exact: true }).click()
        await page.getByRole('dialog', { name: '提货单放大审阅', exact: true }).waitFor({ state: 'visible' })
        result.readonlyPreview = { settled: await settle(page), pages: await sheetGeometry(page, '.document-preview-modal .paper-sheet') }
        assert.equal(result.readonlyPreview.pages.length, 1, 'Read-only expanded review must render exactly one page')
        result.readonlyPreview.pages.forEach(assertA4)
        assert.equal(await page.locator('.document-preview-modal button[data-preview-editable]').count(), 0, 'Read-only enlarged paper must expose static values without quick-edit buttons')
        assert.equal(await page.locator('.document-preview-modal input:not([readonly]):not([disabled]), .document-preview-modal textarea:not([readonly]):not([disabled])').count(), 0,
          'Read-only enlarged preview must not expose editable inputs')
        await page.getByRole('button', { name: '关闭放大预览', exact: true }).click()
        await page.locator('.document-preview-modal').waitFor({ state: 'detached' })
        await settle(page)
        assert(await page.getByRole('button', { name: '放大提货单预览', exact: true })
          .evaluate(element => element === document.activeElement), 'Without prior editing context, close must restore the preview trigger focus')
        result.feedback = 'Read-only UI allows review and blocks editing/export; backend authorization remains mocked'
      } else {
        const expand = page.getByRole('button', { name: '展开第1车明细', exact: true })
        if (await expand.count()) await expand.click()
        const numbers = {
          '第1车货物1提货件数': fixture.draft.lineItems[0].pickupQuantity,
          '第1车货物1送货件数': fixture.draft.lineItems[0].deliveryQuantity,
          '第1车货物1提货吨数': fixture.draft.lineItems[0].pickupTonnage,
          '第1车货物1送货吨数': fixture.draft.lineItems[0].deliveryTonnage,
        }
        const blankNumbers = Object.fromEntries(Object.keys(numbers).map(field => [field, '']))
        assert.equal(await raw.inputValue(), '', 'Blank draft must start with empty raw input')
        for (const field of Object.keys(blankNumbers)) {
          assert.equal(await page.getByLabel(field, { exact: true }).inputValue(), '', 'Blank draft quantity and tonnage must start empty')
        }
        result.blankTransition = { side: 'pickup' }
        result.stage = 'blank-return'
        await returnFromPreview(page, 'pickup', raw, { raw: '', numbers: blankNumbers }, result.blankTransition)
        await raw.fill(fixture.rawInput)
        await page.getByLabel('收货人', { exact: true }).fill('合成待清空收货人')
        await page.getByLabel('收货人', { exact: true }).fill('')
        for (const [field, value] of Object.entries(numbers)) await page.getByLabel(field, { exact: true }).fill(value)
        // Record the actual stabilized values before preview. Normalization on
        // blur belongs to the current editor, not this return-state contract.
        await raw.focus()
        const stableNumbers = {}
        for (const field of Object.keys(numbers)) stableNumbers[field] = await page.getByLabel(field, { exact: true }).inputValue()
        result.quantityInput = { requested: numbers, beforePreview: stableNumbers }
        assert.deepEqual(stableNumbers, numbers, 'Typed quantity and tonnage strings must retain the approved original formatting before preview')
        result.transitions = []
        const values = { raw: fixture.rawInput, numbers: stableNumbers }
        for (const side of ['pickup', 'delivery']) {
          const evidence = { side }
          result.transitions.push(evidence)
          result.stage = `${side}-return`
          await returnFromPreview(page, side, raw, values, evidence)
        }
        assert.equal(await page.getByText(/已导出|保存成功|已保存/).count(), 0, 'Preview return must not show a false write success')
      }
    }
    assert(log.bootstrapReads > 0, 'Synthetic network bootstrap must be observed; VITE_DESIGN_MODE must be false')
    assert.equal(log.blockedRemote, 0, 'The application must not attempt remote or production requests')
    assert.equal(log.blockedWrites, 0, 'Preview flow must not attempt any backend write')
    assert.equal(log.unexpectedReads, 0, 'All API mock boundaries must be declared')
    assert.equal(log.pageErrors, 0, 'Browser must not report an unhandled page error')
    result.stage = 'complete'
    result.passed = true
  } catch (error) { result.error = safeError(error) }
  finally { await context.close(); result.closed = true }
  return result
}

async function main() {
  const options = argumentsForRun()
  if (options.help) {
    process.stdout.write('Node >=22 with --import tsx. Required: --url <loopback> --output <new-directory>. Optional: --backend-url <loopback>; --playwright-module <installed module> (or PLAYWRIGHT_MODULE). No services started; API data is synthetic.\n')
    return
  }
  initializationStage = 'frontend-url'
  const base = loopbackUrl(options.url)
  initializationStage = 'manifest'
  const manifest = JSON.parse(await readFile(resolve(root, 'trada/foundation/shared/src/app-manifest.json'), 'utf8'))
  const formdesk = manifest.apps.find(app => app.key === 'formdesk')
  const backend = loopbackUrl(options['backend-url'] || `http://127.0.0.1:${formdesk.localPort}`)
  backend.pathname = '/api/bootstrap'
  const output = resolve(options.output)
  initializationStage = 'fresh-output-directory'
  await mkdir(output, { recursive: false }) // EEXIST deliberately rejects reused output.
  initializationStage = 'playwright-module'
  const modulePath = options['playwright-module'] || process.env.PLAYWRIGHT_MODULE || 'playwright'
  const playwright = await import(isAbsolute(modulePath) ? pathToFileURL(modulePath).href : modulePath)
  initializationStage = 'synthetic-fixture'
  const { createPreviewReturnFixture } = await import('../fixtures/previewReturnFixture.ts')
  const fixture = createPreviewReturnFixture()
  initializationStage = 'source-fingerprint'
  const testedHead = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim()
  const inputsSHA = await inputFingerprint()
  const report = {
    schemaVersion: 1, testedHead, inputsSHA, createdAt: new Date().toISOString(),
    environment: { node: process.version, platform: process.platform, arch: process.arch,
      frontendOrigin: base.origin, backendOrigin: backend.origin,
      browser: 'chromium', headless: true, deviceScaleFactor: 1, mediaArtifacts: false,
      viewports: [{ width: 1366, height: 900 }, { width: 390, height: 900 }], reducedMotion: ['no-preference', 'reduce'] },
    boundary: { actual: ['Real local Vite application and CSS', 'Real FormDesk editing, resolution and DocumentPreview rendering', 'Real backend unauthenticated bootstrap 401 JSON gate'],
      mocked: ['Synthetic bootstrap user role, identity, records and permissions', 'FormDesk previewUser query targets the synthetic user; no actual identity switch',
        'PassAuth readonly-preview controller status has synthetic actor and context:null', 'Empty Folio catalogs, personal preferences and deletion-notices feed',
        '401/403 bootstrap responses and PassAuth heartbeat'],
      approvedScope: 'User-approved quantity and tonnage original string preservation across preview return; runner does not recalculate those values',
      notProven: ['Real login/session credentials', 'Backend permission enforcement beyond unauthenticated gate', 'PDF renderer/export pagination', 'Production behavior'],
      network: 'Only supplied frontend origin may load. Every API is explicitly mocked; unknown writes blocked and never retried. WebSockets restricted to frontend origin.' },
    measurement: { timing: 'Case firstFeedbackMs uses Node monotonic clock from navigation to observed UI including automation. Transition times use browser performance clock; then finite animations + document.fonts.ready + 3 stable animation frames',
      tolerance: '2 CSS px for restored scroll, original editor viewport and page gaps; A4 ratio tolerance 0.015',
      scrollContract: 'Center editor and focus, capture scroll once; center preview trigger and prove editor no longer fully visible; after close recover the earlier editing viewport within 2 CSS px',
      media: 'No screenshots, video, trace or PDF created' },
    health: {}, cases: [], passed: false, resources: { browserClosed: false, contextCount: 0, serviceOwnership: 'Parent task; runner neither starts nor stops services' },
  }
  let browser
  try {
    browser = await playwright.chromium.launch({ headless: true })
    report.environment.browserVersion = browser.version()
    report.health.frontend = await probe(browser, base)
    report.health.backend = await probe(browser, backend, 401)
    if (!report.health.frontend.passed || !report.health.backend.passed) report.blocker = 'T6'
    else {
      for (const viewport of report.environment.viewports) {
        for (const reducedMotion of report.environment.reducedMotion) {
          for (const mode of ['edit-return', 'readonly', '401', '403']) {
            const result = await runCase(browser, base, fixture, viewport, reducedMotion, mode)
            report.cases.push(result)
            report.resources.contextCount += 1
            process.stdout.write(`${JSON.stringify({ case: result.id, passed: result.passed,
              stage: result.stage, substage: result.transitions?.at(-1)?.stage || result.blankTransition?.stage || null,
              bootstrapReads: result.log.bootstrapReads, unexpectedReads: result.log.unexpectedReads,
              error: result.error || null, completed: report.cases.length })}\n`)
          }
        }
      }
    }
  } catch (error) { report.error = safeError(error) }
  finally {
    if (browser) { await browser.close(); report.resources.browserClosed = true }
    report.inputsUnchanged = inputsSHA === await inputFingerprint()
    report.passed = !report.error && !report.blocker && report.inputsUnchanged
      && report.cases.length === 16 && report.cases.every(item => item.passed && item.closed) && report.resources.browserClosed
    await writeFile(resolve(output, 'preview-return.json'), `${JSON.stringify(report, null, 2)}\n`, { flag: 'wx' })
    process.stdout.write(`${JSON.stringify({ schemaVersion: 1, testedHead, inputsSHA, passed: report.passed,
      cases: report.cases.length, failed: report.cases.filter(item => !item.passed).map(item => item.id), blocker: report.blocker || null,
      browserClosed: report.resources.browserClosed, report: resolve(output, 'preview-return.json') })}\n`)
    if (!report.passed) process.exitCode = 1
  }
}

main().catch(error => { process.stderr.write(`${JSON.stringify({ error: 'Runner initialization failed',
  stage: initializationStage, name: error?.name || 'Error', code: error?.code || null })}\n`); process.exitCode = 1 })

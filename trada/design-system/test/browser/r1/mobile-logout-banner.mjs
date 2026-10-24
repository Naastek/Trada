#!/usr/bin/env node
/** Real 390px logout-error overlay regression for the shared R1 shell. */
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Replay, freshOutput, loadPlaywright, provenance, repoRoot, sha256 } from '../acceptance/runtime.mjs'

const self = fileURLToPath(import.meta.url)

/** Inspect the actual rendered error banner and mobile toggle in Chromium. */
export async function assertMobileLogoutBannerClear(page, result) {
  const geometry = await page.evaluate(() => {
    const toggle = document.querySelector('.mobile-menu-toggle')
    const banner = document.querySelector('.logout-error-banner')
    if (!(toggle instanceof HTMLElement) || !(banner instanceof HTMLElement))
      return { found: false }
    const a = toggle.getBoundingClientRect()
    const b = banner.getBoundingClientRect()
    const overlapWidth = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left))
    const overlapHeight = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top))
    const centerX = a.left + a.width / 2
    const centerY = a.top + a.height / 2
    const hit = document.elementFromPoint(centerX, centerY)
    const visible = (element) => {
      const style = getComputedStyle(element)
      return style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity) > 0
    }
    return {
      found: true,
      toggleVisible: visible(toggle),
      bannerVisible: visible(banner),
      toggle: { x: a.x, y: a.y, width: a.width, height: a.height },
      banner: { x: b.x, y: b.y, width: b.width, height: b.height },
      overlapArea: overlapWidth * overlapHeight,
      centerHitToggle: !!hit && toggle.contains(hit),
      centerHitTag: hit?.tagName ?? null,
      centerHitClass: hit instanceof Element ? hit.className : null,
    }
  })
  result.mobileLogoutGeometry = geometry
  assert.equal(geometry.found, true, 'Mobile logout banner and menu toggle must exist')
  assert.equal(geometry.toggleVisible, true, 'Mobile menu toggle must remain visible')
  assert.equal(geometry.bannerVisible, true, 'Logout error banner must remain visible')
  assert.equal(geometry.overlapArea, 0, 'Logout error banner must not overlap mobile menu toggle')
  assert.equal(geometry.centerHitToggle, true,
    'Mobile menu toggle center must be a real clickable hit target')
  result.checks.push('mobile-banner-toggle-geometry-clear', 'mobile-toggle-center-hit-test')
}

function optionsFrom(argv) {
  const options = { mode: null, playwrightModule: undefined }
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]
    if (arg === '--plan' || arg === '--run') {
      assert.equal(options.mode, null, 'Choose exactly one mode')
      options.mode = arg.slice(2)
    } else if (arg === '--playwright-module') {
      options.playwrightModule = argv[++index]
      assert.ok(options.playwrightModule, 'Missing Playwright module')
    } else throw new Error('Unknown option: ' + arg)
  }
  assert.ok(options.mode, 'Pass --plan or --run')
  return options
}

async function login(context, backend, origin, role) {
  const account = backend.accounts[role]
  const response = await fetch(backend.origin + '/api/auth/login', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: account.username, password: account.password }),
  })
  assert.equal(response.status, 200, 'Real local PassAuth login')
  const rawCookie = response.headers.get('set-cookie')?.split(';', 1)[0]
  assert.ok(rawCookie?.startsWith('passauth_session='))
  const [name, value] = rawCookie.split('=')
  await context.addCookies([{ name, value, url: origin, httpOnly: true, sameSite: 'Lax' }])
  const me = await fetch(backend.origin + '/api/auth/me', { headers: { cookie: name + '=' + value } })
  assert.equal(me.status, 200)
  assert.equal((await me.json()).account.id, account.id)
  return { account, cookie: name + '=' + value }
}

async function runOne(run, backend, service, role, reducedMotion, installNetworkFixture) {
  const meta = { suite: 'r1-mobile-logout-banner', app: 'passauth', role,
    width: 390, reducedMotion }
  await run.runCase(meta, async (context, result) => {
    let page
    try {
      const { account, cookie } = await login(context, backend, service.origin, role)
      await installNetworkFixture(run, context, 'platform', service.origin,
        backend.origin, account, result, { failFirstPassAuthLogout: true })
      page = await context.newPage()
      await page.goto(service.origin + '/', { waitUntil: 'networkidle' })
      await run.environment(page, result)
      const toggle = page.locator('.mobile-menu-toggle')
      const menu = page.locator('.mobile-menu')
      await toggle.click()
      await menu.waitFor({ state: 'visible' })
      await page.locator('.mobile-menu__item--logout').click()
      await page.getByRole('button', { name: /重试退出/ }).waitFor()
      const alive = await fetch(backend.origin + '/api/auth/me', { headers: { cookie } })
      assert.equal(alive.status, 200)
      assert.equal((await alive.json()).account.id, account.id,
        'Failed logout must retain the real PassAuth session')
      await assertMobileLogoutBannerClear(page, result)
      assert.equal(await menu.isVisible(), true, 'Mobile navigation remains open after failed logout')
      const bannerName = `mobile-logout-banner-open-passauth-${role}-${reducedMotion}`
      await run.capture(page, bannerName)
      result.bannerScreenshot = `screenshots/${bannerName}.png`
      await toggle.click()
      await menu.waitFor({ state: 'hidden' })
      result.checks.push('real-toggle-click-closes-mobile-menu')
      await page.getByRole('button', { name: /重试退出/ }).click()
      await page.getByRole('heading', { name: /^登录$/ }).waitFor()
      const revoked = await fetch(backend.origin + '/api/auth/me', { headers: { cookie } })
      assert.equal(revoked.status, 200)
      assert.equal((await revoked.json()).account, null)
      assert.equal(result.apiCalls.filter(call => call.source === 'synthetic-first-logout-failure'
        && call.method === 'POST' && call.status === 503).length, 1)
      assert.equal(result.apiCalls.filter(call => call.source === 'real-passauth'
        && call.method === 'POST' && call.path.endsWith('/auth/logout')
        && call.status === 200).length, 1)
      result.checks.push('synthetic-first-logout-503', 'real-session-retained',
        'real-PassAuth-retry-revokes-session')
    } finally {
      if (page && !page.isClosed()) {
        const name = `mobile-logout-banner-passauth-${role}-${reducedMotion}`
        await run.capture(page, name)
        result.screenshot = `screenshots/${name}.png`
      }
    }
  })
}

async function main(argv = process.argv.slice(2)) {
  const options = optionsFrom(argv)
  if (options.mode === 'plan') {
    console.log(JSON.stringify({ app: 'passauth', width: 390,
      roles: ['admin', 'normal'], motions: ['no-preference', 'reduce'], cases: 4,
      real: ['PassAuth HTTP+SQLite', 'Chromium 390px layout and clicks'],
      synthetic: ['first logout HTTP 503'] }, null, 2))
    return
  }
  assert.equal(process.version.split('.')[0], 'v22', 'Use Node 22')
  assert.equal(process.env.DATABASE_URL, undefined, 'Existing DATABASE_URL refused')
  const before = await provenance()
  const runtime = await loadPlaywright(options.playwrightModule)
  const isolated = Object.fromEntries(['PATH', 'HOME', 'TMPDIR', 'LANG', 'NODE_PATH',
    'PLAYWRIGHT_BROWSERS_PATH'].filter(key => process.env[key]).map(key => [key, process.env[key]]))
  process.env = { ...isolated, NODE_ENV: 'test', VITE_DESIGN_MODE: 'false' }
  const { startPassAuthFixture } = await import('./backend-fixture.ts')
  const { startStokaFixture } = await import('./stoka-fixture.ts')
  const { installNetworkFixture } = await import('./network-fixture.ts')
  const output = await freshOutput(resolve(repoRoot,
    '.codex-local/design-system-r1-20261023/mobile-logout-banner/run-'
      + new Date().toISOString().replace(/[:.]/g, '-') + '-' + randomBytes(4).toString('hex')))
  const run = new Replay(output, { screenshots: true })
  run.report.provenanceBefore = before
  run.report.scriptSha256 = sha256(await readFile(self))
  run.report.suites.push({ suite: 'r1-mobile-logout-banner', expectedCases: 4,
    real: ['PassAuth HTTP+SQLite', 'Chromium 390px layout and actual menu/retry clicks'],
    synthetic: ['first logout HTTP 503'] })
  try {
    run.report.environment.playwright = { version: runtime.packageVersion,
      moduleSha256: runtime.moduleSha256 }
    run.browser = await runtime.chromium.launch({ headless: true })
    run.report.environment.browserVersion = run.browser.version()
    const stoka = await startStokaFixture(run)
    const backend = await startPassAuthFixture(run, stoka)
    const service = await run.startVite('platform')
    try {
      for (const role of ['admin', 'normal'])
        for (const motion of ['no-preference', 'reduce'])
          await runOne(run, backend, service, role, motion, installNetworkFixture)
    } finally { await service.close() }
    assert.equal(run.report.cases.length, 4)
  } catch (error) { run.report.failure = run.cleanError(error) }
  finally {
    run.report.provenanceAfter = await provenance()
    run.report.runnableInputsUnchanged =
      run.report.provenanceAfter.runnableInputSha256 === before.runnableInputSha256
    if (!run.report.runnableInputsUnchanged) run.report.failure ||= 'Runnable inputs changed during replay'
    await run.close()
    if (run.report.failure) run.report.passed = false
    await run.save()
  }
  console.log(JSON.stringify({ output, passed: run.report.passed,
    cases: run.report.cases.length, failed: run.report.cases.filter(item => !item.passed).length,
    cleanupErrors: run.report.cleanupErrors.length }))
  if (!run.report.passed) process.exitCode = 1
}

if (process.argv[1] && resolve(process.argv[1]) === self)
  main().catch(error => { console.error(error.stack || error); process.exitCode = 1 })

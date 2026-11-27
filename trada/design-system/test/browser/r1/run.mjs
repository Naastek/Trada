#!/usr/bin/env node
/** R1 replay. Use --plan until P4/P5 are integrated and the parent gives GO. */
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Replay, freshOutput, loadPlaywright, provenance, repoRoot } from '../acceptance/runtime.mjs'
import { checkContrast, checkCheckboxMarks } from './contrast.mjs'
import { runSamplePages } from './samples.mjs'
let installNetworkFixture

const themeNames = { turquoise: '松石绿', indigo: '靛蓝', terracotta: '赭石', graphite: '石墨' }
const themes = Object.keys(themeNames)
const blockedPreviewReasons = {
  passauth: '当前按目标用户展示应用入口；账号、密码和安全设置不在模拟范围。',
  expenses: '个人报销、发票、附件及收款账户不在双方已有权限的交集内，未加载目标用户的私人工作台。',
  calculator: '保存的测算属于个人资料，不能在模拟中查看。',
  buttercheck: '核对原件和结果只属于原登录会话，不能在模拟中查看。',
  label: '保存的标签模板属于个人资料，不能在模拟中查看。',
}
const expectedNormalRoles = { passauth: '普通用户', formdesk: '普通用户', stoka: '总览看板',
  seal: '用印员', expenses: '普通用户', richer: '业务员', calculator: '普通用户', folio: '普通用户',
  buttercheck: '普通用户', label: '普通用户' }
const expectedRoleRemarks = new Set(['formdesk', 'stoka', 'seal'])
const help = `R1 browser acceptance (existing dependencies only)
  node --import tsx trada/design-system/test/browser/r1/run.mjs --plan
  node --import tsx trada/design-system/test/browser/r1/run.mjs --run [--apps passauth,folio] [--samples-only|--guard-only] [--playwright-module PATH] [--screenshots]
--plan is read-only. --run creates a fresh .codex-local/design-system-r1-20261023/<run>/ receipt.
10 App × admin/normal × 1366/390 × normal/reduced-motion; each case clicks all four presets.
PassAuth login, auth/me and theme GET/PUT use real isolated HTTP+SQLite; business bootstraps are synthetic.
No existing or production database, external OAuth, container, env file or browser session is used.\n`

function parseArgs(argv) {
  const options = { mode: null, apps: null, screenshots: false, samplesOnly: false, guardOnly: false, playwrightModule: undefined }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--help') return { ...options, mode: 'help' }
    if (arg === '--plan' || arg === '--run') { assert.equal(options.mode, null, 'Choose one mode'); options.mode = arg.slice(2); continue }
    if (arg === '--screenshots') { options.screenshots = true; continue }
    if (arg === '--samples-only') { options.samplesOnly = true; continue }
    if (arg === '--guard-only') { options.guardOnly = true; continue }
    if (arg === '--apps' || arg === '--playwright-module') {
      assert.ok(argv[i + 1] && !argv[i + 1].startsWith('--'), `${arg} needs a value`)
      options[arg === '--apps' ? 'apps' : 'playwrightModule'] = argv[++i]; continue
    }
    throw new Error(`Unknown option ${arg}\n${help}`)
  }
  assert.ok(options.mode, help)
  assert.ok(!(options.samplesOnly && options.guardOnly), 'Choose samples-only or guard-only')
  return options
}

async function manifestApps(selection) {
  const manifest = JSON.parse(await readFile(resolve(repoRoot, 'trada/foundation/shared/src/app-manifest.json'), 'utf8'))
  const all = manifest.apps.filter(entry => entry.runtimeEnabled && entry.frontend)
  assert.equal(all.length, 10, 'R1 contract expects exactly ten runtime Apps')
  const requested = selection?.split(',') || all.map(entry => entry.key)
  assert.ok(requested.length && requested.every(key => all.some(entry => entry.key === key)), 'Unknown runtime App')
  assert.equal(new Set(requested).size, requested.length, 'Duplicate App key')
  return all.filter(entry => requested.includes(entry.key))
}

function cookieFrom(response) {
  const cookie = response.headers.get('set-cookie')?.split(';', 1)[0]
  assert.ok(cookie && cookie.startsWith('passauth_session='), 'Real PassAuth login did not set a session cookie')
  const [name, value] = cookie.split('=')
  return { name, value }
}

async function login(context, backend, pageOrigin, role) {
  const account = backend.accounts[role]
  const response = await fetch(`${backend.origin}/api/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: account.username, password: account.password }),
  })
  assert.equal(response.status, 200, `Real PassAuth ${role} login`)
  const session = cookieFrom(response)
  await context.addCookies([{ ...session, url: pageOrigin, httpOnly: true, sameSite: 'Lax' }])
  const me = await fetch(`${backend.origin}/api/auth/me`, { headers: { cookie: `${session.name}=${session.value}` } })
  assert.equal(me.status, 200)
  const body = await me.json()
  assert.equal(body.account.id, account.id, `Real ${role} auth/me identity`)
  return { session, accountId: body.account.id, account: body.account }
}

async function realThemeState(backend, session, accountId) {
  const response = await fetch(`${backend.origin}/api/auth/preferences/theme`, { headers: {
    cookie: `${session.name}=${session.value}`, 'X-Trada-Expected-Account': accountId,
  } })
  assert.equal(response.status, 200, 'Real PassAuth theme GET')
  assert.equal(response.headers.get('cache-control'), 'no-store')
  const state = await response.json()
  assert.ok(themes.includes(state.theme), 'Real PassAuth theme enum')
  assert.ok(Number.isSafeInteger(state.revision) && state.revision >= 0, 'Real PassAuth theme revision')
  return state
}
async function realTheme(backend, session, accountId) {
  return (await realThemeState(backend, session, accountId)).theme
}

async function openPicker(page, width) {
  if (width === 390) await page.locator('.mobile-menu-toggle').click()
  else await page.getByRole('button', { name: '用户菜单', exact: true }).click()
  const radio = page.getByRole('menuitemradio', { name: themeNames.turquoise })
  await radio.waitFor({ state: 'visible' })
}

async function selectTheme(page, width, theme) {
  await openPicker(page, width)
  const radio = page.getByRole('menuitemradio', { name: themeNames[theme], exact: true })
  await radio.focus()
  if (width === 1366) await page.keyboard.press('Enter')
  else await radio.click()
  await page.waitForFunction(label => {
    const item = [...document.querySelectorAll('[role="menuitemradio"]')].find(element => element.textContent?.trim() === label)
    return !item || item.getAttribute('aria-checked') === 'true'
  }, themeNames[theme])
}

async function styleSnapshot(page) {
  return page.evaluate(() => {
    const root = document.documentElement, style = getComputedStyle(root)
    const sidebar = document.querySelector('.app-shell__sidebar, .sidebar, aside')
    const sidebarStyle = sidebar ? getComputedStyle(sidebar) : null
    return { theme: root.dataset.theme ?? root.getAttribute('data-trada-theme'), brand: style.getPropertyValue('--color-brand').trim(),
      sidebarToken: style.getPropertyValue('--color-sidebar-bg').trim(), sidebarBackground: sidebarStyle?.backgroundColor ?? null,
      overflow: root.scrollWidth > innerWidth + 1 }
  })
}

async function checkSharedChrome(page, entry, allApps, account, width, result) {
  if (entry.key === 'label' && width === 1366) {
    const expand = page.getByRole('button', { name: '展开导航' })
    assert.equal(await expand.count(), 1, 'Label must expose its default collapsed navigation')
    await expand.click()
    result.expandedDefaultCollapsedSidebar = true
  }
  const identity = page.locator('.sidebar-user-menu__identity')
  await identity.locator('strong').waitFor({ state: 'attached' })
  assert.equal(await identity.locator('strong').count(), 1, 'Identity appears once in shared sidebar menu')
  assert.equal((await identity.locator('strong').textContent()).trim(), account.displayName)
  const detail = await identity.locator('.sidebar-user-menu__metadata').textContent()
  assert.ok(detail.trim(), 'Identity role line must be present')
  const username = identity.locator('.sidebar-user-menu__username')
  if (await username.count()) assert.equal((await username.textContent()).trim(), account.username)
  const role = (await identity.locator('.sidebar-user-menu__role').textContent()).trim()
  const expectedRole = account.isPlatformAdmin ? '管理员' : expectedNormalRoles[entry.key]
  assert.equal(role, expectedRole, `${entry.key}: shared identity must show the effective local role`)
  const remark = (await identity.locator('.sidebar-user-menu__remark').allTextContents()).join('')
  assert.equal(remark, expectedRoleRemarks.has(entry.key) ? ' · 备注：R1 备注' : '',
    `${entry.key}: shared identity remark must match the synthetic local profile`)
  assert.doesNotMatch(detail, /主档只读|可维护|只读模拟|权限 key|角色键|退出后清除/)
  result.identity = { displayNameMatchesRealAccount: true, roleLine: detail, effectiveRole: role, remark }

  if (width === 1366) {
    const roleBounds = await identity.evaluate(element => {
      const role = element.querySelector('.sidebar-user-menu__role')
      if (!role || !role.firstChild) return null
      const range = document.createRange()
      range.selectNodeContents(role)
      const textRect = range.getBoundingClientRect()
      const identityRect = element.getBoundingClientRect()
      return { text: role.textContent?.trim(), textRect: { left: textRect.left, right: textRect.right,
        top: textRect.top, bottom: textRect.bottom, width: textRect.width, height: textRect.height },
      identityRect: { left: identityRect.left, right: identityRect.right, top: identityRect.top, bottom: identityRect.bottom } }
    })
    assert.ok(roleBounds?.text && roleBounds.textRect.width > 0 && roleBounds.textRect.height > 0,
      'Desktop identity role must render actual text')
    const tolerance = 0.5
    assert.ok(roleBounds.textRect.left >= roleBounds.identityRect.left - tolerance &&
      roleBounds.textRect.right <= roleBounds.identityRect.right + tolerance &&
      roleBounds.textRect.top >= roleBounds.identityRect.top - tolerance &&
      roleBounds.textRect.bottom <= roleBounds.identityRect.bottom + tolerance,
    `Desktop role text must fit the visible identity bounds: ${JSON.stringify(roleBounds)}`)
    result.identity.visibleRoleBounds = roleBounds
    await page.locator('.sidebar-app-switch__summary').hover()
    await page.locator('.sidebar-app-switch__menu').waitFor({ state: 'visible' })
    const names = await page.locator('.sidebar-app-switch__option:not(.sidebar-app-switch__overview-option) .sidebar-app-switch__option-name').allTextContents()
    assert.deepEqual([...names].sort(), allApps.map(app => app.label).sort(), `${entry.key}: switcher brand coverage`)
    const categoryNames = await page.locator('.sidebar-app-switch__group').evaluateAll(elements => elements.map(element => element.getAttribute('aria-label')))
    assert.ok(categoryNames.length >= 1 && categoryNames.every(Boolean), 'Switcher category names')
    const current = page.locator('.sidebar-app-switch__option[aria-current="page"]')
    assert.equal(await current.count(), 1)
    assert.match(await current.textContent(), new RegExp(entry.label))
    const currentURL = page.url()
    await current.click()
    assert.equal(page.url(), currentURL, `${entry.key}: current desktop destination must preserve URL`)
    await page.keyboard.press('Escape')
  } else {
    await page.locator('.mobile-menu-toggle').click()
    const names = await page.locator('.mobile-menu a').evaluateAll(elements => elements.map(element => {
      const directText = [...element.childNodes].filter(node => node.nodeType === Node.TEXT_NODE)
        .map(node => node.textContent ?? '').join('').trim()
      return element.querySelector(':scope > span')?.textContent?.trim() || directText || element.textContent?.trim()
    }).filter(Boolean))
    result.mobileBrandLinks = names
    for (const app of allApps) assert.equal(names.filter(name => name === app.label).length, 1, `${entry.key}: mobile ${app.label} brand`)
    const current = page.locator('a.mobile-menu__item[aria-current="page"]')
    assert.equal(await current.count(), 1)
    const currentURL = page.url()
    await current.click()
    assert.equal(page.url(), currentURL, `${entry.key}: current mobile destination must preserve URL`)
    if (await page.locator('.mobile-menu').isVisible()) await page.locator('.mobile-menu-toggle').click()
  }
  result.checks.push('one-real-account-identity', 'effective-role-line',
    ...(width === 1366 ? ['desktop-role-text-fits-identity'] : []), 'ten-brand-app-switch',
    'current-app-marker', 'current-app-no-navigation')
}

async function runMatrix(run, apps, backend) {
  const expectedComputed = new Map()
  const suite = { suite: 'r1-theme-matrix', expectedCases: run.options.guardOnly ? 0 : apps.length * 8, real: ['PassAuth login/auth/me/theme GET/PUT', 'SQLite persisted theme'],
    synthetic: ['Each business App bootstrap and data API'], uncovered: ['Production PostgreSQL', 'real OAuth', 'physical touch device', 'production CSP'] }
  run.report.suites.push(suite)
  const previewSuite = { suite: 'r1-preview-per-app', expectedCases: run.options.guardOnly ? 0 : apps.length,
    real: ['PassAuth admin login and read-only preview session HTTP'], synthetic: ['Business App bootstrap/data'],
    contract: 'No theme GET/PUT and disabled choices while previewing a target account' }
  run.report.suites.push(previewSuite)
  const sessionSuite = { suite: 'r1-session-per-app', expectedCases: run.options.guardOnly ? 0 : apps.length,
    real: ['PassAuth session revoked in isolated SQLite', 'theme PUT returns real 401'],
    synthetic: ['Business App bootstrap/data'], contract: '401 opens non-dismissable login gate' }
  run.report.suites.push(sessionSuite)
  const logoutSuite = { suite: 'r1-logout-cross-tab-per-app', expectedCases: apps.length,
    real: ['PassAuth logout retry reaches isolated SQLite', 'same-origin browser storage event to second tab'],
    synthetic: ['First PassAuth logout HTTP 503', 'Business App bootstrap/data'],
    contract: 'Failed logout retains session/workspace; retry revokes session, redirects, and gates another tab' }
  run.report.suites.push(logoutSuite)
  const deniedSuite = { suite: 'r1-permission-403-per-app', expectedCases: apps.length,
    real: ['PassAuth ordinary account admin API 403 for platform'],
    synthetic: ['Business App entry API 403 for nine workbenches'],
    contract: 'Denied entry does not mount the workspace or read theme; ordinary PassAuth has no management navigation' }
  run.report.suites.push(deniedSuite)
  for (const entry of apps) {
    const app = entry.frontend.workspace.split('/').at(-1)
    const service = await run.startVite(app)
    try {
      if (!run.options.guardOnly) {
      for (const role of ['admin', 'normal']) for (const width of [1366, 390]) for (const reducedMotion of ['no-preference', 'reduce']) {
        await run.runCase({ suite: suite.suite, app: entry.key, role, width, reducedMotion }, async (context, result) => {
          const { session, accountId, account } = await login(context, backend, service.origin, role)
          await installNetworkFixture(run, context, app, service.origin, backend.origin, account, result)
          result.authUserId = accountId
          result.beforeTheme = await realTheme(backend, session, accountId)
          await context.addInitScript(() => {
            const observer = new MutationObserver(() => {
              if (!document.querySelector('.sidebar-user-menu__identity')) return
              const root = document.documentElement, style = getComputedStyle(root)
              window.__r1FirstAuthenticatedTheme = {
                theme: root.dataset.theme ?? null, brand: style.getPropertyValue('--color-brand').trim(),
                sidebarToken: style.getPropertyValue('--color-sidebar-bg').trim(),
              }
              observer.disconnect()
            })
            observer.observe(document, { childList: true, subtree: true })
          })
          const page = await context.newPage()
          await page.goto(`${service.origin}/`, { waitUntil: 'networkidle' })
          await run.environment(page, result)
          await checkSharedChrome(page, entry, apps.length === 10 ? apps : await manifestApps(null), account, width, result)
          result.firstAuthenticatedFrame = await page.evaluate(() => window.__r1FirstAuthenticatedTheme ?? null)
          assert.ok(result.firstAuthenticatedFrame?.brand, 'First authenticated workspace style was not captured')
          const expectedAtOpen = expectedComputed.get(result.beforeTheme)
          if (expectedAtOpen) {
            assert.equal(result.firstAuthenticatedFrame.brand, expectedAtOpen.brand,
              `${entry.key}/${role}: first workspace frame used another theme`)
            assert.equal(result.firstAuthenticatedFrame.sidebarToken, expectedAtOpen.sidebarToken)
          }
          result.styles = {}
          result.contrast = {}
          for (const theme of themes) {
            await selectTheme(page, width, theme)
            let saved = null
            for (let attempt = 0; attempt < 40; attempt++) {
              saved = await realTheme(backend, session, accountId)
              if (saved === theme) break
              await new Promise(resolve => setTimeout(resolve, 100))
            }
            assert.equal(saved, theme, `${entry.key}/${role}: theme PUT must persist via real PassAuth`)
            await page.evaluate(() => Promise.all(document.getAnimations()
              .filter(animation => animation.playState === 'running'
                && animation.effect?.getComputedTiming().iterations !== Infinity)
              .map(animation => animation.finished.catch(() => {}))))
            result.styles[theme] = await styleSnapshot(page)
            assert.ok(result.styles[theme].brand, `${entry.key}: missing shared brand token`)
            assert.equal(result.styles[theme].overflow, false, `${entry.key}: horizontal overflow`)
            const previous = expectedComputed.get(theme)
            const computed = { brand: result.styles[theme].brand, sidebarToken: result.styles[theme].sidebarToken }
            if (previous) assert.deepEqual(computed, previous, `${entry.key}: App-local brand/sidebar token override`)
            else expectedComputed.set(theme, computed)
            result.contrast[theme] = await checkContrast(page, width, theme, openPicker)
          }
          assert.equal(result.firstAuthenticatedFrame.brand, result.styles[result.beforeTheme].brand,
            `${entry.key}/${role}: first workspace frame brand did not match the persisted preset`)
          assert.equal(result.firstAuthenticatedFrame.sidebarToken, result.styles[result.beforeTheme].sidebarToken,
            `${entry.key}/${role}: first workspace frame sidebar token did not match the persisted preset`)
          assert.equal(new Set(themes.map(theme => result.styles[theme].brand)).size, 4, 'Four presets need four distinct computed brand colors')
          await page.reload({ waitUntil: 'networkidle' })
          assert.equal(await realTheme(backend, session, accountId), 'graphite')
          result.afterReload = await styleSnapshot(page)
          assert.equal(result.afterReload.brand, result.styles.graphite.brand, 'Reload must restore persisted theme')
          assert.ok(result.apiCalls.some(call => call.source === 'real-passauth' && call.path.endsWith('/auth/preferences/theme') && call.method === 'GET'))
          assert.ok(result.apiCalls.some(call => call.source === 'real-passauth' && call.path.endsWith('/auth/preferences/theme') && call.method === 'PUT'))
          result.checks.push('real-login-auth-me', 'first-authenticated-theme', 'shared-identity-and-switcher',
            'four-picker-interactions', 'four-real-SQLite-PUTs', 'computed-colors', 'computed-contrast', 'reload', 'network-isolation')
          await run.capture(page, `r1-${entry.key}-${role}-${width}-${reducedMotion}`)
        })
      }
      await run.runCase({ suite: previewSuite.suite, app: entry.key, role: 'admin-preview-normal', width: 390, reducedMotion: 'reduce', preview: true }, async (context, result) => {
        const { session } = await login(context, backend, service.origin, 'admin')
        const started = await fetch(`${backend.origin}/api/passauth/readonly-preview`, { method: 'POST',
          headers: { cookie: `${session.name}=${session.value}`, 'content-type': 'application/json' },
          body: JSON.stringify({ targetAccountId: backend.accounts.normal.id }) })
        assert.equal(started.status, 200, 'Real PassAuth preview session')
        const cookie = started.headers.getSetCookie().map(value => value.split(';', 1)[0]).find(value => value.startsWith('passauth_readonly_preview='))
        assert.ok(cookie)
        const [name, value] = cookie.split('=')
        await context.addCookies([{ name, value, url: service.origin, httpOnly: true, sameSite: 'Lax' }])
        const target = { ...backend.accounts.normal, displayName: 'R1 normal', isPlatformAdmin: false }
        await installNetworkFixture(run, context, app, service.origin, backend.origin, target, result)
        const page = await context.newPage()
        await page.goto(`${service.origin}/`, { waitUntil: 'networkidle' })
        await page.getByRole('region', { name: '只读模拟状态' }).waitFor()
        if (entry.key in blockedPreviewReasons) {
          result.previewMainText = (await page.locator('main').innerText()).slice(0, 1500)
          assert.ok(result.previewMainText.split(/\n+/).map(line => line.trim()).includes(blockedPreviewReasons[entry.key]),
            `${entry.key}: the exact restricted-preview reason must be rendered`)
          await page.locator('.mobile-menu-toggle').click()
          assert.ok(await page.locator('.mobile-menu').getByText(entry.label, { exact: true }).count(),
            `${entry.key} blocked preview must still offer the target App entry`)
          assert.equal(await page.getByRole('menuitemradio').count(), 0,
            `${entry.key} blocked preview must not render a writable theme selector`)
          const previewStyle = await styleSnapshot(page)
          assert.equal(previewStyle.brand, expectedComputed.get('turquoise')?.brand,
            `${entry.key} blocked preview must use the default theme, not the actor preference`)
          assert.equal(result.apiCalls.filter(call => call.path.endsWith('/auth/preferences/theme')).length, 0)
          assert.equal(result.apiCalls.filter(call => call.source === 'synthetic-workbench').length, 0,
            `${entry.key} restricted preview must not bootstrap the private workbench`)
          result.checks.push('real-preview-session', 'exact-blocked-reason', 'target-App-entry',
            'default-theme', 'no-theme-selector', 'no-theme-GET-PUT-in-preview', 'no-private-bootstrap')
          await run.capture(page, `r1-${entry.key}-preview-390`)
          return
        }
        await page.locator('.mobile-menu-toggle').click()
        const options = page.getByRole('menuitemradio')
        await options.first().waitFor()
        assert.equal(await options.count(), 4)
        for (let index = 0; index < 4; index++) assert.equal(await options.nth(index).isDisabled(), true)
        assert.equal(result.apiCalls.filter(call => call.path.endsWith('/auth/preferences/theme')).length, 0)
        result.checks.push('real-preview-session', 'four-disabled-theme-choices', 'no-theme-GET-PUT-in-preview')
        await run.capture(page, `r1-${entry.key}-preview-390`)
      })
      await run.runCase({ suite: sessionSuite.suite, app: entry.key, role: 'normal', width: 1366, reducedMotion: 'reduce' }, async (context, result) => {
        const { session, account } = await login(context, backend, service.origin, 'normal')
        await installNetworkFixture(run, context, app, service.origin, backend.origin, account, result)
        const page = await context.newPage()
        await page.goto(`${service.origin}/`, { waitUntil: 'networkidle' })
        await openPicker(page, 1366)
        backend.repository.revokeSessionToken(session.value)
        await page.getByRole('menuitemradio', { name: themeNames.indigo, exact: true }).click()
        await page.getByRole('dialog', { name: '登录已过期' }).waitFor()
        assert.ok(result.apiCalls.some(call => call.source === 'real-passauth' && call.path.endsWith('/auth/preferences/theme')
          && call.method === 'PUT' && call.status === 401), 'Theme 401 must reach actual PassAuth backend')
        assert.equal(await page.getByRole('dialog', { name: '登录已过期' }).getByRole('button', { name: '关闭弹窗' }).count(), 0)
        result.checks.push('real-session-revocation', 'real-theme-PUT-401', 'non-dismissable-session-gate')
        await run.capture(page, `r1-${entry.key}-theme-401`)
      })
      }
      await run.runCase({ suite: logoutSuite.suite, app: entry.key, role: 'normal', width: 1366, reducedMotion: 'reduce' }, async (context, result) => {
        const { session, account } = await login(context, backend, service.origin, 'normal')
        await installNetworkFixture(run, context, app, service.origin, backend.origin, account, result,
          { failFirstPassAuthLogout: true })
        const first = await context.newPage(), second = await context.newPage()
        await Promise.all([first.goto(`${service.origin}/`, { waitUntil: 'networkidle' }),
          second.goto(`${service.origin}/`, { waitUntil: 'networkidle' })])
        await first.locator('.sidebar-user-menu__identity strong').waitFor({ state: 'attached' })
        await second.locator('.sidebar-user-menu__identity strong').waitFor({ state: 'attached' })
        await first.getByRole('button', { name: '用户菜单', exact: true }).click()
        await first.getByRole('menuitem', { name: /退出/ }).click()
        const retry = first.getByRole('button', { name: /重试退出/ })
        if (entry.key === 'label') await first.getByText(/退出失败|请重试/).first().waitFor()
        else await retry.first().waitFor()
        const alive = await fetch(`${backend.origin}/api/auth/me`, { headers: { cookie: `${session.name}=${session.value}` } })
        assert.equal(alive.status, 200, `${entry.key}: failed logout must retain real PassAuth session`)
        assert.equal(await first.locator('.sidebar-user-menu__identity strong').textContent(), account.displayName)
        assert.equal(await second.getByRole('dialog', { name: '登录已过期' }).count(), 0,
          `${entry.key}: failed logout must not revoke another tab`)
        if (await retry.count()) await retry.first().click()
        else {
          await first.getByRole('button', { name: '用户菜单', exact: true }).click()
          await first.getByRole('menuitem', { name: /退出/ }).click()
        }
        await second.getByRole('dialog', { name: '登录已过期' }).waitFor()
        assert.equal(await second.getByRole('dialog', { name: '登录已过期' }).getByRole('button', { name: '关闭弹窗' }).count(), 0)
        if (entry.key === 'passauth') await first.getByRole('heading', { name: /^登录$/ }).waitFor()
        else await first.waitForURL(url => url.pathname === '/trada/login')
        const revoked = await fetch(`${backend.origin}/api/auth/me`, { headers: { cookie: `${session.name}=${session.value}` } })
        assert.equal(revoked.status, 200, `${entry.key}: auth/me contract returns null account after logout`)
        assert.equal((await revoked.json()).account, null, `${entry.key}: retry must revoke real PassAuth session`)
        assert.equal(result.apiCalls.filter(call => call.method === 'POST' && call.path.endsWith('/auth/logout')
          && call.source === 'synthetic-first-logout-failure').length, 1)
        assert.equal(result.apiCalls.filter(call => call.method === 'POST' && call.path.endsWith('/auth/logout')
          && call.source === 'real-passauth' && call.status === 200).length, 1)
        result.checks.push('synthetic-first-logout-503', 'real-session-retained-on-failure',
          'second-tab-stays-active-on-failure', 'real-PassAuth-retry-revokes-session',
          entry.key === 'passauth' ? 'login-view' : 'login-redirect', 'same-origin-cross-tab-hard-gate')
        await run.capture(second, `r1-${entry.key}-cross-tab-revoked`)
      })
      await run.runCase({ suite: deniedSuite.suite, app: entry.key, role: 'normal', width: 1366,
        reducedMotion: 'reduce' }, async (context, result) => {
        const { session, account } = await login(context, backend, service.origin, 'normal')
        await installNetworkFixture(run, context, app, service.origin, backend.origin, account, result,
          { denyWorkbenchEntry: entry.key !== 'passauth' })
        const page = await context.newPage()
        await page.goto(`${service.origin}/`, { waitUntil: 'networkidle' })
        if (entry.key === 'passauth') {
          await page.getByRole('heading', { name: /我的账号/ }).waitFor()
          assert.equal(await page.getByRole('navigation', { name: 'PassAuth 导航' })
            .getByRole('button', { name: /用户与权限|权限调试|权限检查/ }).count(), 0)
          const denied = await fetch(`${backend.origin}/api/passauth/accounts`, {
            headers: { cookie: `${session.name}=${session.value}` } })
          assert.equal(denied.status, 403, 'Real PassAuth ordinary account must be denied management API')
          result.checks.push('ordinary-account-no-management-navigation', 'real-management-API-403')
        } else {
          await page.waitForFunction(() => /无权限|暂无|尚未开通|无法打开|加载失败|R1 合成无权限/.test(document.body.textContent || ''))
          assert.equal(await page.locator('.sidebar-user-menu__identity').count(), 0,
            `${entry.key}: denied workbench must not mount account shell`)
          assert.ok(result.apiCalls.some(call => call.source === 'synthetic-workbench' && call.status === 403),
            `${entry.key}: explicit synthetic business 403 must be observed`)
          assert.equal(result.apiCalls.filter(call => call.path.endsWith('/auth/preferences/theme')).length, 0,
            `${entry.key}: denied workbench must not read theme`)
          result.checks.push('synthetic-business-entry-403', 'denied-workspace-closed', 'no-theme-GET-on-denied-entry')
        }
        await run.capture(page, `r1-${entry.key}-permission-403`)
      })
    } finally { await service.close() }
  }
  assert.equal(run.report.cases.filter(item => item.suite === suite.suite).length, suite.expectedCases)
  assert.equal(run.report.cases.filter(item => item.suite === previewSuite.suite).length, previewSuite.expectedCases)
  assert.equal(run.report.cases.filter(item => item.suite === sessionSuite.suite).length, sessionSuite.expectedCases)
  assert.equal(run.report.cases.filter(item => item.suite === logoutSuite.suite).length, logoutSuite.expectedCases)
  assert.equal(run.report.cases.filter(item => item.suite === deniedSuite.suite).length, deniedSuite.expectedCases)
}

async function runAccountIsolation(run, backend) {
  const suite = { suite: 'r1-account-isolation', expectedCases: 1,
    real: ['Two separate real PassAuth logins and one SQLite database', '401/preview mutation gates'] }
  run.report.suites.push(suite)
  await run.runCase({ suite: suite.suite, app: 'passauth', width: 1366, reducedMotion: 'reduce' }, async (context, result) => {
    // The context is only a controlled cookie jar; no browser navigation is needed for this real API/SQLite check.
    const a = await login(context, backend, 'http://127.0.0.1', 'normal')
    const b = await login(context, backend, 'http://127.0.0.1', 'other')
    assert.notEqual(a.accountId, b.accountId)
    const aBefore = await realThemeState(backend, a.session, a.accountId)
    const put = await fetch(`${backend.origin}/api/auth/preferences/theme`, { method: 'PUT',
      headers: { cookie: `${a.session.name}=${a.session.value}`, 'content-type': 'application/json',
        'X-Trada-Expected-Account': a.accountId, 'X-Trada-Theme-Revision': String(aBefore.revision) },
      body: JSON.stringify({ theme: 'indigo' }) })
    assert.equal(put.status, 200)
    assert.equal((await put.json()).revision, aBefore.revision + 1)
    assert.equal(await realTheme(backend, a.session, a.accountId), 'indigo')
    assert.equal(await realTheme(backend, b.session, b.accountId), 'turquoise')
    const themeUrl = `${backend.origin}/api/auth/preferences/theme`
    const crossCookie = { cookie: `${b.session.name}=${b.session.value}`, 'X-Trada-Expected-Account': a.accountId }
    assert.equal((await fetch(themeUrl, { headers: crossCookie })).status, 401, 'B cookie must reject A controller GET')
    assert.equal((await fetch(themeUrl, { method: 'PUT', headers: { ...crossCookie, 'content-type': 'application/json' },
      body: JSON.stringify({ theme: 'graphite' }) })).status, 401, 'B cookie must reject A controller PUT')
    assert.equal(await realTheme(backend, b.session, b.accountId), 'turquoise', 'Rejected A controller cannot change B preference')
    const stale = await fetch(themeUrl, { method: 'PUT', headers: {
      cookie: `${a.session.name}=${a.session.value}`, 'content-type': 'application/json',
      'X-Trada-Expected-Account': a.accountId, 'X-Trada-Theme-Revision': String(aBefore.revision),
    }, body: JSON.stringify({ theme: 'graphite' }) })
    assert.equal(stale.status, 409, 'Stale revision must not overwrite a newer theme')
    assert.equal((await stale.json()).code, 'THEME_REVISION_CONFLICT')
    assert.equal(await realTheme(backend, a.session, a.accountId), 'indigo')
    const logout = await fetch(`${backend.origin}/api/auth/logout`, { method: 'POST',
      headers: { cookie: `${a.session.name}=${a.session.value}` } })
    assert.equal(logout.status, 200)
    assert.equal((await fetch(themeUrl, { headers: { cookie: `${a.session.name}=${a.session.value}`,
      'X-Trada-Expected-Account': a.accountId } })).status, 401)
    const again = await login(context, backend, 'http://127.0.0.1', 'normal')
    assert.equal(again.accountId, a.accountId)
    assert.equal(await realTheme(backend, again.session, again.accountId), 'indigo', 'Real logout and login retain SQLite preference')
    assert.equal((await fetch(themeUrl)).status, 401, 'Anonymous theme GET must be gated')
    const forcedToken = backend.repository.createSession(backend.accounts.forced.id)
    assert.equal((await fetch(themeUrl, { headers: { cookie: `passauth_session=${forcedToken}` } })).status, 401)
    assert.throws(() => backend.repository.createSession(backend.accounts.disabled.id),
      /inactive platform account/, 'Disabled account cannot mint a new session')
    // Exercise an actual state transition: an existing session is revoked when
    // the isolated account is disabled, then the theme API rejects that cookie.
    backend.repository.setAccountStatus(backend.accounts.disabled.id, 'active')
    const disabledToken = backend.repository.createSession(backend.accounts.disabled.id)
    backend.repository.setAccountStatus(backend.accounts.disabled.id, 'disabled')
    assert.equal((await fetch(themeUrl, { headers: { cookie: `passauth_session=${disabledToken}` } })).status, 401)
    const preview = await fetch(`${backend.origin}/api/passauth/readonly-preview`, { method: 'POST',
      headers: { cookie: `${again.session.name}=${again.session.value}`, 'content-type': 'application/json' },
      body: JSON.stringify({ targetAccountId: b.accountId }) })
    // normal is not an administrator; the real preview API must reject it.
    assert.equal(preview.status, 403)
    const admin = await login(context, backend, 'http://127.0.0.1', 'admin')
    const started = await fetch(`${backend.origin}/api/passauth/readonly-preview`, { method: 'POST',
      headers: { cookie: `${admin.session.name}=${admin.session.value}`, 'content-type': 'application/json' },
      body: JSON.stringify({ targetAccountId: b.accountId }) })
    assert.equal(started.status, 200)
    const previewCookie = started.headers.getSetCookie().map(value => value.split(';', 1)[0]).find(value => value.startsWith('passauth_readonly_preview='))
    assert.ok(previewCookie)
    const previewHeaders = { cookie: `${admin.session.name}=${admin.session.value}; ${previewCookie}`,
      'X-Trada-Expected-Account': admin.accountId,
      'X-Trada-Theme-Revision': String((await realThemeState(backend, admin.session, admin.accountId)).revision) }
    assert.equal((await fetch(themeUrl, { headers: previewHeaders })).status, 403)
    assert.equal((await fetch(themeUrl, { method: 'PUT', headers: { ...previewHeaders, 'content-type': 'application/json' },
      body: JSON.stringify({ theme: 'graphite' }) })).status, 403)
    result.checks.push('two-real-account-ids', 'real-SQLite-account-isolation', 'cross-account-GET-PUT-401-B-unchanged',
      'stale-revision-409-no-write',
      'real-logout-relogin-persistence', 'anonymous-forced-disabled-401', 'preview-GET-PUT-403')
  })
}

async function runCrossAccountController(run, backend) {
  const suite = { suite: 'r1-cross-account-controller', expectedCases: 1,
    real: ['A controller theme GET/PUT through real PassAuth HTTP with B session cookie', 'B SQLite theme unchanged'],
    synthetic: ['Folio workbench actor bootstrap'] }
  run.report.suites.push(suite)
  const service = await run.startVite('folio')
  try {
    await run.runCase({ suite: suite.suite, app: 'folio', role: 'normal-to-other', width: 1366,
      reducedMotion: 'reduce' }, async (context, result) => {
      const a = await login(context, backend, service.origin, 'normal')
      await installNetworkFixture(run, context, 'folio', service.origin, backend.origin, a.account, result)
      const page = await context.newPage()
      await page.goto(`${service.origin}/`, { waitUntil: 'networkidle' })
      await openPicker(page, 1366)
      const aBefore = await realTheme(backend, a.session, a.accountId)
      const attemptedTheme = themes.find(theme => theme !== aBefore)
      assert.ok(attemptedTheme)
      const b = await login(context, backend, service.origin, 'other')
      const bBefore = await realTheme(backend, b.session, b.accountId)
      const bPage = await context.newPage()
      await bPage.route('**/trada/folio/api/bootstrap', route => route.fulfill({ json: {
        actor: { authUserId: b.accountId, username: b.account.username, displayName: b.account.displayName,
          isPlatformAdmin: false, role: 'sales', canEdit: false },
        masterDataMode: 'read-model', catalogs: [['groups', '往来集团', '集团名称'], ['entities', '往来单位', '主体名称'],
          ['products', '产品', '产品名称'], ['skus', '规格', '规格名称'], ['locations', '地点', '地点名称']]
          .map(([key, label, nameField]) => ({ key, label, nameField, fields: [{ name: nameField, type: 'text' }] })),
        records: [], sync: { configured: false, running: false, lastRun: null, counts: {}, conflicts: [] },
      } }))
      await bPage.goto(`${service.origin}/`, { waitUntil: 'networkidle' })
      assert.equal((await bPage.locator('.sidebar-user-menu__identity strong').textContent()).trim(), b.account.displayName)
      await page.getByRole('menuitemradio', { name: themeNames[attemptedTheme], exact: true }).click()
      await page.getByRole('dialog', { name: '登录已过期' }).first().waitFor()
      const mismatch = call => call.source === 'real-passauth' && call.path.endsWith('/auth/preferences/theme')
        && call.expectedAccount === a.accountId && call.status === 401
      assert.ok(result.apiCalls.some(call => mismatch(call) && call.method === 'PUT'),
        'An A theme controller with B cookie must receive a real 401 on PUT')
      assert.equal(await realTheme(backend, b.session, b.accountId), bBefore,
        'Rejected A theme controller must not write B preference')
      assert.equal(await bPage.getByRole('dialog', { name: '登录已过期' }).count(), 0,
        'A identity mismatch must not broadcast a false session revocation to B tab')
      await openPicker(bPage, 1366)
      await bPage.getByRole('menuitemradio', { name: themeNames.graphite, exact: true }).click()
      for (let attempt = 0; attempt < 40; attempt++) {
        if (await realTheme(backend, b.session, b.accountId) === 'graphite') break
        await new Promise(resolve => setTimeout(resolve, 100))
      }
      assert.equal(await realTheme(backend, b.session, b.accountId), 'graphite',
        'Unaffected B tab remains able to save its own preference')
      await page.reload({ waitUntil: 'networkidle' })
      assert.ok(result.apiCalls.some(call => mismatch(call) && call.method === 'GET'),
        'An A theme controller with B cookie must receive a real 401 on GET')
      assert.equal(await realTheme(backend, b.session, b.accountId), 'graphite')
      assert.equal(await bPage.getByRole('dialog', { name: '登录已过期' }).count(), 0)
      result.accountIds = { controller: a.accountId, cookie: b.accountId }
      result.checks.push('A-controller-B-cookie-real-GET-401', 'A-controller-B-cookie-real-PUT-401',
        'B-SQLite-theme-unchanged-until-valid-B-write', 'B-tab-remains-active-and-writable')
    })
  } finally { await service.close() }
}

async function runFormDeskLocalPreview(run, backend) {
  const suite = { suite: 'r1-formdesk-local-preview', expectedCases: 1,
    real: ['PassAuth administrator login and unchanged SQLite preference'],
    synthetic: ['FormDesk local previewUser bootstrap'],
    contract: 'Local previewUser URL disables theme choices without theme GET/PUT' }
  run.report.suites.push(suite)
  const service = await run.startVite('formdesk')
  try {
    await run.runCase({ suite: suite.suite, app: 'formdesk', role: 'admin-previewUser', width: 390,
      reducedMotion: 'reduce', preview: true }, async (context, result) => {
      const { session, accountId, account } = await login(context, backend, service.origin, 'admin')
      const before = await realTheme(backend, session, accountId)
      await installNetworkFixture(run, context, 'formdesk', service.origin, backend.origin, account, result)
      const page = await context.newPage()
      await page.goto(`${service.origin}/?previewUser=r1-local-target`, { waitUntil: 'networkidle' })
      assert.equal(new URL(page.url()).searchParams.get('previewUser'), 'r1-local-target')
      await openPicker(page, 390)
      const options = page.getByRole('menuitemradio')
      assert.equal(await options.count(), 4)
      for (let index = 0; index < 4; index++) assert.equal(await options.nth(index).isDisabled(), true)
      assert.equal(result.apiCalls.filter(call => call.path.endsWith('/auth/preferences/theme')).length, 0)
      assert.equal(await realTheme(backend, session, accountId), before)
      result.checks.push('local-previewUser-URL', 'four-disabled-theme-choices',
        'no-theme-GET-PUT-in-local-preview', 'real-SQLite-preference-unchanged')
    })
  } finally { await service.close() }
}

async function runBrowserLogin(run, backend) {
  const allApps = await manifestApps(null)
  const suite = { suite: 'r1-passauth-form-login', expectedCases: 1,
    real: ['Browser submits PassAuth login form', 'HTTP Set-Cookie session', 'auth/me reads same SQLite actor'],
    synthetic: ['Post-login workbench ancillary APIs'] }
  run.report.suites.push(suite)
  const service = await run.startVite('platform')
  try {
    await run.runCase({ suite: suite.suite, app: 'passauth', role: 'admin', width: 1366,
      reducedMotion: 'reduce' }, async (context, result) => {
      const account = backend.accounts.admin
      await installNetworkFixture(run, context, 'platform', service.origin, backend.origin, account, result)
      const page = await context.newPage()
      await page.goto(service.origin, { waitUntil: 'networkidle' })
      await page.getByRole('heading', { name: '登录', exact: true }).waitFor()
      await page.getByRole('textbox', { name: '用户名' }).fill(account.username)
      await page.getByLabel('密码', { exact: true }).fill(account.password)
      await page.getByRole('button', { name: '登录', exact: true }).click()
      await page.getByRole('heading', { name: '选择要打开的软件' }).waitFor()
      const picker = page.getByRole('radiogroup', { name: '软件选择' })
      await picker.getByRole('radio').nth(9).waitFor()
      assert.equal(await picker.getByRole('radio').count(), 10)
      for (const entry of allApps) {
        const destination = picker.locator(`[role="radio"][data-radio-value^="/trada/${entry.key}/"]`)
        assert.equal(await destination.count(), 1, `${entry.key}: destination must be unique`)
        assert.equal(await destination.isDisabled(), false, `${entry.key}: administrator destination must be available`)
        assert.equal(await destination.getByText(entry.label, { exact: true }).count(), 1,
          `${entry.key}: destination must show manifest label ${entry.label}`)
      }
      const categories = await page.locator('.login-destination-category-name').allTextContents()
      assert.deepEqual(categories, ['效率工具', '流程办理', '业务管理', '基础服务'])
      const cookies = await context.cookies(service.origin)
      const session = cookies.find(cookie => cookie.name === 'passauth_session')
      assert.ok(session?.httpOnly && session.value, 'Browser form login must set an httpOnly PassAuth cookie')
      const me = await page.evaluate(async () => {
        const response = await fetch('/api/auth/me', { credentials: 'include' })
        return { status: response.status, body: await response.json() }
      })
      assert.equal(me.status, 200)
      assert.equal(me.body.account.id, account.id)
      await page.locator('[role="radio"][data-radio-value^="/trada/passauth/"]').click()
      await page.getByRole('button', { name: '打开软件' }).click()
      await page.locator('.sidebar-user-menu__identity strong').waitFor()
      assert.equal((await page.locator('.sidebar-user-menu__identity strong').textContent()).trim(), me.body.account.displayName)
      result.checks.push('browser-form-credentials-submitted', 'httpOnly-session-cookie',
        'browser-auth-me-same-real-account', 'admin-ten-enabled-Chinese-categorized-destinations',
        'software-picker-opens-PassAuth-workspace')
      await run.capture(page, 'r1-passauth-form-login')
    })
  } finally { await service.close() }
}

async function runUnopenedTargetPicker(run, backend) {
  const suite = { suite: 'r1-ordinary-authorized-picker-before-grant', expectedCases: 1,
    real: ['Browser form login for a real ordinary PassAuth account with no App grants',
      'PassAuth SQLite grant-gated destinations'], synthetic: [] }
  run.report.suites.push(suite)
  const service = await run.startVite('platform')
  try {
    await run.runCase({ suite: suite.suite, app: 'passauth', role: 'ordinary-unopened-target', width: 1366,
      reducedMotion: 'reduce' }, async (context, result) => {
      const target = backend.accounts.uiTarget
      assert.equal(backend.repository.listModuleGrants(target.id).some(grant => grant.enabled), false)
      await installNetworkFixture(run, context, 'platform', service.origin, backend.origin, target, result)
      const page = await context.newPage()
      await page.goto(`${service.origin}/trada/login`, { waitUntil: 'networkidle' })
      await page.getByRole('textbox', { name: '用户名' }).fill(target.username)
      await page.getByLabel('密码', { exact: true }).fill(target.password)
      await page.getByRole('button', { name: '登录', exact: true }).click()
      await page.getByRole('heading', { name: '选择要打开的软件' }).waitFor()
      const picker = page.getByRole('radiogroup', { name: '软件选择' })
      await picker.getByRole('radio').nth(9).waitFor()
      assert.equal(await picker.getByRole('radio').count(), 10)
      const destination = key => picker.locator(`[role="radio"][data-radio-value^="/trada/${key}/"]`)
      assert.equal(await destination('passauth').isDisabled(), false)
      for (const key of ['folio', 'stoka', 'richer']) assert.equal(await destination(key).isDisabled(), true,
        `${key}: ungranted ordinary account must see a disabled destination`)
      const categories = await page.locator('.login-destination-category-name').allTextContents()
      assert.deepEqual(categories, ['效率工具', '流程办理', '业务管理', '基础服务'])
      result.picker = { options: 10, enabled: ['passauth'], disabledExamples: ['folio', 'stoka', 'richer'],
        categoryNames: categories }
      result.checks.push('real-ordinary-form-login', 'ten-Chinese-categorized-destinations',
        'PassAuth-enabled', 'Folio-Stoka-Richer-disabled-before-grant')
      await run.capture(page, 'r1-ordinary-authorized-picker-before-grant')
    })
  } finally { await service.close() }
}

async function runBrowserGrantAndRole(run, backend, stoka) {
  const suite = { suite: 'r1-browser-grant-profile-role', expectedCases: 1,
    real: ['PassAuth UI Folio and Stoka grants write isolated SQLite', 'Folio HTTP checks real PassAuth module access',
      'Stoka internal profile and role writes pg-mem',
      'Browser reload rereads saved grant and role state'],
    injectedFault: 'Second Stoka role write commits upstream; browser receives synthetic 503 to force readback' }
  run.report.suites.push(suite)
  const { startAuthenticatedFolioFixture } = await import('./folio-auth-fixture.ts')
  const folioAuth = await startAuthenticatedFolioFixture(run, backend)
  const service = await run.startVite('platform')
  try {
    await run.runCase({ suite: suite.suite, app: 'passauth+stoka', role: 'admin', width: 1366,
      reducedMotion: 'reduce' }, async (context, result) => {
      const { account } = await login(context, backend, service.origin, 'admin')
      const target = backend.accounts.uiTarget
      assert.equal(backend.repository.listModuleGrants(target.id).some(grant => grant.moduleKey === 'stoka' && grant.enabled), false)
      assert.equal(backend.repository.listModuleGrants(target.id).some(grant => grant.moduleKey === 'folio' && grant.enabled), false)
      const targetLogin = await fetch(`${backend.origin}/api/auth/login`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: target.username, password: target.password }),
      })
      assert.equal(targetLogin.status, 200)
      const targetSession = cookieFrom(targetLogin)
      const folioBootstrap = () => fetch(`${folioAuth.origin}/trada/folio/api/bootstrap`, {
        headers: { cookie: `${targetSession.name}=${targetSession.value}` },
      })
      const beforeGrant = await folioBootstrap()
      assert.equal(beforeGrant.status, 403, 'Real Folio HTTP must deny ungranted ordinary account')
      result.realFolioBeforeGrant = beforeGrant.status
      await installNetworkFixture(run, context, 'platform', service.origin, backend.origin, account, result)
      const page = await context.newPage()
      result.taskStages = []
      result.clicks = { total: 0, byStage: {} }
      const click = async (locator, stage) => {
        await locator.click()
        result.clicks.total++
        result.clicks.byStage[stage] = (result.clicks.byStage[stage] ?? 0) + 1
      }
      await page.goto(`${service.origin}/?view=permissions`, { waitUntil: 'networkidle' })
      await click(page.getByRole('button', { name: new RegExp(`配置角色与权限：.*${target.username}`) }), 'open-account')
      const detail = page.getByRole('dialog', { name: new RegExp(`账号设置：.*${target.username}`) })
      await click(detail.getByRole('tab', { name: 'App 开通' }), 'open-grants')
      await click(detail.getByRole('checkbox', { name: 'Folio', exact: true }), 'enable-grant')
      await click(detail.getByRole('checkbox', { name: 'Stoka', exact: true }), 'enable-grant')
      result.taskStages.push('grant-draft: Folio and Stoka selected')
      await click(detail.getByRole('button', { name: '保存开通' }), 'save-grants')
      await detail.getByText('开通状态已保存并核对').waitFor()
      assert.ok(backend.repository.listModuleGrants(target.id).some(grant => grant.moduleKey === 'stoka' && grant.enabled))
      assert.ok(backend.repository.listModuleGrants(target.id).some(grant => grant.moduleKey === 'folio' && grant.enabled))
      result.checkedGrantMarkContrast = await checkCheckboxMarks(page, ['checkedMarkWithContent'])
      const afterGrant = await folioBootstrap()
      assert.equal(afterGrant.status, 200, 'Real Folio HTTP must admit granted ordinary account')
      const folioBoot = await afterGrant.json()
      assert.equal(folioBoot.actor.authUserId, target.id)
      assert.equal(folioBoot.actor.isPlatformAdmin, false)
      result.realFolioAfterGrant = { status: afterGrant.status, actorAuthUserIdMatches: true,
        hasSyntheticReadModel: folioBoot.masterDataMode === 'read-model-preview' }
      result.taskStages.push('grant-saved: real SQLite Folio and Stoka grants')
      const profilePath = `/internal/platform/users/${encodeURIComponent(target.id)}/permissions`
      const profile = await fetch(`${stoka.origin}${profilePath}`, { headers: { 'x-trada-internal-token': stoka.token } })
      assert.equal(profile.status, 200)
      assert.equal((await profile.json()).profile.authUserId, target.id)
      result.taskStages.push('Stoka-profile: real internal HTTP profile initialized')
      await click(detail.getByRole('tab', { name: '业务权限' }), 'open-business-role')
      const stokaRoles = detail.getByRole('radiogroup', { name: 'Stoka 角色' })
      await click(stokaRoles.locator('[role="radio"][data-radio-value="planner"]'), 'select-role')
      await detail.getByRole('textbox', { name: `输入 ${target.username} 确认 Stoka` }).fill(target.username)
      await click(detail.getByRole('button', { name: '保存 Stoka' }), 'save-role')
      await detail.getByText('Stoka 权限已保存').waitFor()
      const roleAfter = await fetch(`${stoka.origin}${profilePath}`, { headers: { 'x-trada-internal-token': stoka.token } })
      assert.equal((await roleAfter.json()).profile.role, 'planner')
      result.taskStages.push('planner-role: real Stoka role saved')
      let injectLostResponse = false
      await page.route(`**/api/passauth/accounts/${target.id}/business-permissions/stoka/role`, async route => {
        if (!injectLostResponse) return route.fallback()
        injectLostResponse = false
        const request = route.request()
        const backendPath = new URL(request.url()).pathname.replace(/^\/trada\/passauth(?=\/api\/)/, '')
        const upstream = await fetch(`${backend.origin}${backendPath}`, { method: request.method(),
          headers: { cookie: request.headers().cookie, 'content-type': 'application/json' }, body: request.postData() })
        result.injectedUpstreamStatus = upstream.status
        if (upstream.status !== 200) return route.fulfill({ status: 502, json: { message: 'R1 upstream write did not commit' } })
        result.injectedCommittedRoleWrite = true
        return route.fulfill({ status: 503, json: { message: 'R1 simulated response loss after commit' } })
      })
      await click(stokaRoles.locator('[role="radio"][data-radio-value="dashboard_viewer"]'), 'select-role')
      await detail.getByRole('textbox', { name: `输入 ${target.username} 确认 Stoka` }).fill(target.username)
      injectLostResponse = true
      await click(detail.getByRole('button', { name: '保存 Stoka' }), 'save-role')
      await detail.getByRole('button', { name: '重新读取实际权限' }).waitFor()
      assert.equal(result.injectedCommittedRoleWrite, true)
      result.taskStages.push('role-response-lost: upstream committed, browser received synthetic 503')
      await click(detail.getByRole('button', { name: '重新读取实际权限' }), 'explicit-readback')
      await detail.getByText('已重新读取该 App 的实际权限').waitFor()
      assert.equal(await stokaRoles.locator('[role="radio"][data-radio-value="dashboard_viewer"]').getAttribute('aria-checked'), 'true')
      const finalProfile = await fetch(`${stoka.origin}${profilePath}`, { headers: { 'x-trada-internal-token': stoka.token } })
      assert.equal((await finalProfile.json()).profile.role, 'dashboard_viewer')
      result.taskStages.push('role-readback: actual dashboard_viewer displayed')
      await page.reload({ waitUntil: 'networkidle' })
      result.reloads = 1
      if (await detail.isVisible()) result.taskStages.push('reload: account detail restored from URL')
      else await click(page.getByRole('button', { name: new RegExp(`配置角色与权限：.*${target.username}`) }), 'reopen-after-reload')
      await click(detail.getByRole('tab', { name: 'App 开通' }), 'reopen-grants-after-reload')
      assert.equal(await detail.getByRole('checkbox', { name: 'Folio', exact: true }).getAttribute('aria-checked'), 'true')
      assert.equal(await detail.getByRole('checkbox', { name: 'Stoka', exact: true }).getAttribute('aria-checked'), 'true')
      await click(detail.getByRole('tab', { name: '业务权限' }), 'reopen-role-after-reload')
      assert.equal(await stokaRoles.locator('[role="radio"][data-radio-value="dashboard_viewer"]').getAttribute('aria-checked'), 'true')
      result.taskStages.push('reload: Folio and Stoka grants plus Stoka role reread through browser')
      result.checks.push('browser-App-grant', 'real-Folio-before-403-after-200', 'real-Stoka-profile-created', 'browser-business-role-save',
        'committed-write-response-loss', 'explicit-readback-restores-actual-role',
        'Folio-and-Stoka-grants-survive-browser-reload', 'Stoka-role-survives-browser-reload')
      await run.capture(page, 'r1-browser-grant-profile-role')
    })
    const pickerSuite = { suite: 'r1-ordinary-authorized-picker-after-grant', expectedCases: 1,
      real: ['Fresh PassAuth browser login reads saved Folio and Stoka grants'], synthetic: [] }
    run.report.suites.push(pickerSuite)
    await run.runCase({ suite: pickerSuite.suite, app: 'passauth', role: 'ordinary-granted', width: 390,
      reducedMotion: 'reduce' }, async (context, result) => {
      const target = backend.accounts.uiTarget
      await installNetworkFixture(run, context, 'platform', service.origin, backend.origin, target, result)
      const page = await context.newPage()
      await page.goto(`${service.origin}/trada/login`, { waitUntil: 'networkidle' })
      await page.getByRole('textbox', { name: '用户名' }).fill(target.username)
      await page.getByLabel('密码', { exact: true }).fill(target.password)
      await page.getByRole('button', { name: '登录', exact: true }).click()
      const picker = page.getByRole('radiogroup', { name: '软件选择' })
      await picker.waitFor()
      const destination = key => picker.locator(`[role="radio"][data-radio-value^="/trada/${key}/"]`)
      for (const key of ['folio', 'stoka']) assert.equal(await destination(key).isDisabled(), false)
      assert.equal(await destination('richer').isDisabled(), true)
      await destination('folio').focus()
      await page.keyboard.press('Space')
      assert.equal(await destination('folio').getAttribute('aria-checked'), 'true')
      await page.getByRole('button', { name: '打开软件' }).focus()
      await page.keyboard.press('Enter')
      await page.waitForURL(url => url.pathname.startsWith('/trada/folio/'))
      result.checks.push('fresh-browser-reads-Folio-Stoka-grants', 'Richer-remains-disabled',
        'narrow-keyboard-Space-selects-Folio', 'keyboard-Enter-opens-destination')
      await run.capture(page, 'r1-ordinary-picker-after-grant-keyboard')
    })
    const folioSuite = { suite: 'r1-browser-real-folio-entry', expectedCases: 1,
      real: ['Folio GET bootstrap HTTP verifies live PassAuth cookie and SQLite grant', 'Folio browser renders ordinary actor'],
      synthetic: ['Folio read-model transport and ancillary browser APIs'] }
    run.report.suites.push(folioSuite)
    const folioService = await run.startVite('folio')
    try {
      await run.runCase({ suite: folioSuite.suite, app: 'folio', role: 'ordinary-granted', width: 390,
        reducedMotion: 'reduce' }, async (context, result) => {
        const { account } = await login(context, backend, folioService.origin, 'uiTarget')
        await installNetworkFixture(run, context, 'folio', folioService.origin, backend.origin, account, result,
          { authenticatedFolioOrigin: folioAuth.origin })
        const page = await context.newPage()
        await page.goto(`${folioService.origin}/trada/folio/`, { waitUntil: 'networkidle' })
        await page.locator('.sidebar-user-menu__identity strong').waitFor({ state: 'attached' })
        assert.equal((await page.locator('.sidebar-user-menu__identity strong').textContent()).trim(), account.displayName)
        assert.ok(result.apiCalls.some(call => call.source === 'real-folio-auth' &&
          call.method === 'GET' && call.path === '/trada/folio/api/bootstrap' && call.status === 200),
        'Folio browser bootstrap must reach real local Folio HTTP authentication')
        assert.equal(await page.getByText('没有权限进入').count(), 0)
        result.checks.push('real-Folio-browser-bootstrap-200', 'granted-ordinary-actor-visible',
          'isolated-SQLite-read-model-not-production')
        await run.capture(page, 'r1-browser-real-folio-entry')
      })
    } finally { await folioService.close() }
  } finally { await service.close(); await folioAuth.close() }
}

export async function main(argv = process.argv.slice(2)) {
  const options = parseArgs(argv)
  if (options.mode === 'help') { console.log(help); return }
  const apps = await manifestApps(options.apps)
  if (options.mode === 'plan') {
    console.log(JSON.stringify({ apps: apps.map(entry => ({ key: entry.key, workspace: entry.frontend.workspace })),
      matrixCases: apps.length * 8, previewCases: apps.length, sessionCases: apps.length,
      logoutCrossTabCases: apps.length,
      permission403Cases: apps.length,
      sampleCases: apps.filter(entry => ['passauth', 'folio', 'stoka', 'richer'].includes(entry.key)).length * 4,
      accessFlowCases: options.apps ? 0 : 3,
      focusedExtras: { folioCrossAccount: apps.some(entry => entry.key === 'folio') ? 1 : 0,
        formdeskLocalPreview: apps.some(entry => entry.key === 'formdesk') ? 1 : 0 },
      presetsPerCase: themes, realPassAuth: true,
      syntheticWorkbench: true, runRequired: true }, null, 2)); return
  }
  assert.ok(!process.env.NODE_ENV || ['test', 'development'].includes(process.env.NODE_ENV), 'Production/staging environment refused')
  assert.equal(process.env.DATABASE_URL, undefined, 'Existing DATABASE_URL refused')
  const runtime = await loadPlaywright(options.playwrightModule)
  // Import server modules only after dropping inherited database/remote/service configuration.
  const isolatedEnvironment = Object.fromEntries(['PATH', 'HOME', 'TMPDIR', 'LANG', 'NODE_PATH',
    'PLAYWRIGHT_BROWSERS_PATH'].filter(key => process.env[key]).map(key => [key, process.env[key]]))
  process.env = { ...isolatedEnvironment, NODE_ENV: 'test', VITE_DESIGN_MODE: 'false' }
  const { startPassAuthFixture } = await import('./backend-fixture.ts')
  const { startStokaFixture } = await import('./stoka-fixture.ts')
  const { startFolioFixture } = await import('../acceptance/folio-fixture.ts')
  const { runRealPermissions } = await import('./permissions.ts')
  ;({ installNetworkFixture } = await import('./network-fixture.ts'))
  const output = await freshOutput(resolve(repoRoot, '.codex-local/design-system-r1-20261023', `run-${new Date().toISOString().replace(/[:.]/g, '-')}-${randomBytes(4).toString('hex')}`))
  const run = new Replay(output, options)
  run.report.invocation = { command: 'node --import tsx trada/design-system/test/browser/r1/run.mjs --run', apps: apps.map(entry => entry.key),
    source: 'current working tree', dataPolicy: 'Only this fresh run directory; DB and receipt retained',
    noExternalNetwork: true, noExistingDatabase: true, noCredentialsRecorded: true }
  let interrupted = false
  const interrupt = () => { interrupted = true; if (run.browser) void run.browser.close().catch(() => {}) }
  process.once('SIGINT', interrupt); process.once('SIGTERM', interrupt)
  try {
    run.report.provenanceBefore = await provenance()
    run.report.environment.playwright = { version: runtime.packageVersion, moduleSha256: runtime.moduleSha256 }
    run.browser = await runtime.chromium.launch({ headless: true, handleSIGINT: false, handleSIGTERM: false })
    run.report.environment.browserVersion = run.browser.version()
    const stoka = await startStokaFixture(run)
    const folio = await startFolioFixture(run)
    const backend = await startPassAuthFixture(run, stoka)
    if (!options.apps) await runRealPermissions(run, backend, stoka, folio)
    if (!options.samplesOnly) {
      await runMatrix(run, apps, backend)
      if (!options.guardOnly && !options.apps) await runAccountIsolation(run, backend)
      if (!options.guardOnly && apps.some(entry => entry.key === 'folio')) await runCrossAccountController(run, backend)
      if (!options.guardOnly && apps.some(entry => entry.key === 'formdesk')) await runFormDeskLocalPreview(run, backend)
    }
    if (!options.guardOnly && apps.some(entry => entry.key === 'passauth')) await runBrowserLogin(run, backend)
    if (!options.guardOnly && apps.some(entry => entry.key === 'passauth')) await runUnopenedTargetPicker(run, backend)
    if (!options.guardOnly && apps.some(entry => entry.key === 'passauth')) await runBrowserGrantAndRole(run, backend, stoka)
    if (!options.guardOnly && !options.samplesOnly && !options.apps) {
      const { runAccessFlows } = await import('./access-flows.mjs')
      await runAccessFlows(run, backend)
    }
    if (!options.guardOnly && (!options.apps || options.samplesOnly)) await runSamplePages(run, apps, backend, folio, login, installNetworkFixture)
  } catch (error) { run.report.failure = run.cleanError(error) }
  finally {
    try {
      run.report.provenanceAfter = await provenance()
      run.report.runnableInputsUnchanged = run.report.provenanceBefore?.runnableInputSha256 === run.report.provenanceAfter.runnableInputSha256
      if (!run.report.runnableInputsUnchanged) run.report.failure ||= 'Runnable inputs changed during replay'
    } catch (error) { run.report.failure ||= run.cleanError(error) }
    await run.close()
    if (run.report.failure || interrupted) { run.report.passed = false; await run.save() }
    process.removeListener('SIGINT', interrupt); process.removeListener('SIGTERM', interrupt)
  }
  console.log(JSON.stringify({ output, passed: run.report.passed, cases: run.report.cases.length,
    failed: run.report.cases.filter(item => !item.passed).length, cleanupErrors: run.report.cleanupErrors.length }))
  if (!run.report.passed) process.exitCode = 1
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) main().catch(error => { console.error(error.message); process.exitCode = 1 })

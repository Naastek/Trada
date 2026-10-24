/** P4 PassAuth browser flows against an isolated, real local PassAuth fixture. */
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { hashPassword } from '../../../../../backend/apps/platform/server/auth/password.ts'
import { installNetworkFixture } from './network-fixture.ts'

function createTarget(backend, label) {
  const username = `r1-access-${label}-${randomBytes(5).toString('hex')}`
  const password = randomBytes(36).toString('base64url')
  const account = backend.repository.createAccount({
    username, displayName: `R1 access ${label}`, passwordHash: hashPassword(password),
    isPlatformAdmin: false, status: 'active', mustChangePassword: false,
  })
  return { id: account.id, username }
}

async function loginAdmin(context, backend, pageOrigin) {
  const admin = backend.accounts.admin
  const response = await fetch(`${backend.origin}/api/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: admin.username, password: admin.password }),
  })
  assert.equal(response.status, 200, 'isolated PassAuth admin login')
  const cookie = response.headers.get('set-cookie')?.split(';', 1)[0]
  assert.ok(cookie?.startsWith('passauth_session='), 'real httpOnly session cookie')
  const [name, value] = cookie.split('=')
  await context.addCookies([{ name, value, url: pageOrigin, httpOnly: true, sameSite: 'Lax' }])
  const me = await fetch(`${backend.origin}/api/auth/me`, { headers: { cookie } })
  assert.equal(me.status, 200)
  assert.equal((await me.json()).account.id, admin.id)
  return { id: admin.id, username: admin.username, displayName: 'R1 admin', isPlatformAdmin: true }
}

function detailFor(page, target) {
  return page.getByRole('dialog', { name: new RegExp(`账号设置：.*${target.username}`) })
}

async function openTarget(page, target) {
  const action = page.getByRole('button', { name: new RegExp(`配置角色与权限：.*${target.username}`) })
  await action.click()
  const detail = detailFor(page, target)
  await detail.waitFor()
  await page.waitForFunction(id => new URL(location.href).searchParams.get('account') === id, target.id)
  return detail
}

async function setAccountType(page, detail, type) {
  await detail.getByRole('combobox', { name: '账号类型', exact: true }).click()
  await page.getByRole('dialog', { name: '账号类型选择器' }).getByRole('option', {
    name: type === 'platform_admin' ? '平台管理员' : '普通账号', exact: true,
  }).click()
}

async function waitUrl(page, accountId, section) {
  await page.waitForFunction(({ accountId, section }) => {
    const params = new URL(location.href).searchParams
    return params.get('view') === 'permissions' && params.get('account') === accountId && params.get('section') === section
  }, { accountId, section })
}

export async function runAccessFlows(run, backend) {
  const suite = {
    suite: 'r1-passauth-access-flows', expectedCases: 3,
    real: ['Browser, real PassAuth login/session and isolated SQLite account type/grant writes'],
    synthetic: ['Unrelated workbench APIs only'],
    limits: ['No production or user database', 'No external authentication'],
  }
  run.report.suites.push(suite)
  const service = await run.startVite('platform')
  try {
    await run.runCase({ suite: suite.suite, app: 'passauth', role: 'admin', flow: 'dirty-history', width: 1366,
      reducedMotion: 'reduce' }, async (context, result) => {
      const target = createTarget(backend, 'history')
      const admin = await loginAdmin(context, backend, service.origin)
      await installNetworkFixture(run, context, 'platform', service.origin, backend.origin, admin, result)
      const page = await context.newPage()
      await page.goto(`${service.origin}/?view=permissions`, { waitUntil: 'networkidle' })
      const detail = await openTarget(page, target)
      await detail.getByRole('tab', { name: 'App 开通' }).click()
      await waitUrl(page, target.id, 'modules')
      const folio = detail.getByRole('checkbox', { name: 'Folio', exact: true })
      await folio.click()
      assert.equal(await folio.isChecked(), true)
      assert.equal(backend.repository.listModuleGrants(target.id).some(grant => grant.moduleKey === 'folio' && grant.enabled), false,
        'draft cannot write the real grant')

      await detail.getByRole('tab', { name: '业务权限' }).click()
      let guard = page.getByRole('dialog', { name: '保存修改后继续？' })
      await guard.waitFor()
      await guard.getByRole('button', { name: '取消' }).click()
      await waitUrl(page, target.id, 'modules')
      assert.equal(await folio.isChecked(), true, 'cancelled section navigation retains draft')
      result.checks.push('dirty-section-cancel-preserves-draft-and-url')

      // The modal covers the sidebar; dispatch its actual nav button in the page
      // to exercise the same top-level changeView guard without bypassing React.
      await page.locator('.passauth-sidebar-nav button').filter({ hasText: '我的账号' }).evaluate(button => button.click())
      guard = page.getByRole('dialog', { name: '保存修改后继续？' })
      await guard.waitFor()
      await guard.getByRole('button', { name: '取消' }).click()
      await waitUrl(page, target.id, 'modules')
      assert.equal(await folio.isChecked(), true, 'cancelled top-level navigation retains draft')
      result.checks.push('dirty-top-level-cancel-preserves-draft-and-url')

      await page.goBack({ waitUntil: 'domcontentloaded' }).catch(() => undefined)
      guard = page.getByRole('dialog', { name: '保存修改后继续？' })
      await guard.waitFor()
      await guard.getByRole('button', { name: '取消' }).click()
      await waitUrl(page, target.id, 'modules')
      assert.equal(await folio.isChecked(), true, 'cancelled back navigation retains draft')
      result.checks.push('dirty-back-cancel-preserves-draft-and-url')

      await detail.getByRole('button', { name: '放弃修改' }).click()
      assert.equal(await folio.isChecked(), false)
      await page.waitForFunction(() => [...document.querySelectorAll('.account-detail-dialog-actions button')]
        .some(button => button.textContent?.trim() === '确认保存' && button.disabled))
      await page.waitForTimeout(100)
      const backUrls = []
      for (let attempt = 0; attempt < 3; attempt++) {
        await page.goBack({ waitUntil: 'domcontentloaded' })
        backUrls.push(page.url())
        if (new URL(page.url()).searchParams.get('section') === 'profile') break
      }
      result.historyAfterAbandon = backUrls.map(url => new URL(url).search)
      await waitUrl(page, target.id, 'profile')
      await page.goForward({ waitUntil: 'domcontentloaded' }).catch(() => undefined)
      await waitUrl(page, target.id, 'modules')
      await page.reload({ waitUntil: 'networkidle' })
      await waitUrl(page, target.id, 'modules')
      assert.equal(await detailFor(page, target).getByRole('checkbox', { name: 'Folio', exact: true }).isChecked(), false)
      result.checks.push('back-forward-reload-restore-section-and-account-with-real-unsaved-grant')
      await run.capture(page, 'r1-passauth-dirty-history')
    })

    await run.runCase({ suite: suite.suite, app: 'passauth', role: 'admin', flow: 'account-type-stages', width: 1366,
      reducedMotion: 'reduce' }, async (context, result) => {
      const target = createTarget(backend, 'type')
      const admin = await loginAdmin(context, backend, service.origin)
      await installNetworkFixture(run, context, 'platform', service.origin, backend.origin, admin, result)
      const page = await context.newPage()
      await page.goto(`${service.origin}/?view=permissions`, { waitUntil: 'networkidle' })
      let detail = await openTarget(page, target)
      result.taskStages = ['select ordinary target']

      await setAccountType(page, detail, 'platform_admin')
      assert.equal(backend.repository.getAccountById(target.id).isPlatformAdmin, false, 'type change stays draft')
      await detail.getByRole('textbox', { name: new RegExp(`输入 ${target.username} 确认账号设置变更`) }).fill(target.username)
      const promotion = page.waitForResponse(response => response.url().endsWith(`/${target.id}/profile`) && response.request().method() === 'PATCH')
      await detail.getByRole('button', { name: '确认保存' }).click()
      assert.equal((await promotion).status(), 200, 'real promotion response')
      assert.equal(backend.repository.getAccountById(target.id).isPlatformAdmin, true)
      result.taskStages.push('confirm promotion', 'read back platform administrator')
      await page.reload({ waitUntil: 'networkidle' })
      await waitUrl(page, target.id, 'profile')
      detail = detailFor(page, target)
      await detail.getByRole('tab', { name: 'App 开通' }).click()
      await detail.getByText('平台管理员始终开通全部 App。').waitFor()
      await detail.getByRole('tab', { name: '基本信息' }).click()

      await setAccountType(page, detail, 'standard')
      assert.equal(backend.repository.getAccountById(target.id).isPlatformAdmin, true, 'downgrade stays draft')
      await detail.getByRole('textbox', { name: new RegExp(`输入 ${target.username} 确认账号设置变更`) }).fill(target.username)
      const demotion = page.waitForResponse(response => response.url().endsWith(`/${target.id}/profile`) && response.request().method() === 'PATCH')
      await detail.getByRole('button', { name: '确认保存' }).click()
      assert.equal((await demotion).status(), 200, 'real demotion response')
      assert.equal(backend.repository.getAccountById(target.id).isPlatformAdmin, false)
      result.taskStages.push('confirm demotion', 'read back ordinary account')
      await page.reload({ waitUntil: 'networkidle' })
      await waitUrl(page, target.id, 'profile')
      detail = detailFor(page, target)
      await detail.getByRole('tab', { name: 'App 开通' }).click()
      assert.equal(await detail.getByRole('checkbox', { name: 'Folio', exact: true }).isChecked(), false,
        'ordinary grants are a separate second stage')
      result.taskStages.push('ordinary App configuration becomes a separate step')
      result.checks.push('ordinary-admin-ordinary-confirmed-separate-writes-and-real-readback')
      await run.capture(page, 'r1-passauth-account-type-stages')
    })

    await run.runCase({ suite: suite.suite, app: 'passauth', role: 'admin', flow: 'mobile-keyboard', width: 390,
      reducedMotion: 'reduce' }, async (context, result) => {
      const target = createTarget(backend, 'keyboard')
      const admin = await loginAdmin(context, backend, service.origin)
      await installNetworkFixture(run, context, 'platform', service.origin, backend.origin, admin, result)
      const page = await context.newPage()
      result.taskStages = ['select target', 'configure opening', 'save and verify', 'close detail']
      result.clicks = { total: 0, byStage: {} }
      result.keyboardSteps = []
      const press = async (key, stage) => {
        await page.keyboard.press(key)
        result.keyboardSteps.push({ key, stage })
      }
      await page.goto(`${service.origin}/?view=permissions`, { waitUntil: 'networkidle' })
      const action = page.getByRole('button', { name: new RegExp(`配置角色与权限：.*${target.username}`) })
      await action.focus()
      await press('Enter', 'select target')
      const detail = detailFor(page, target)
      await detail.waitFor()
      await detail.getByRole('tab', { name: 'App 开通' }).focus()
      await press('Space', 'configure opening')
      await waitUrl(page, target.id, 'modules')
      const folio = detail.getByRole('checkbox', { name: 'Folio', exact: true })
      await folio.focus()
      await press('Space', 'configure opening')
      assert.equal(await folio.isChecked(), true)
      await press('Tab', 'move through opening controls')
      await detail.getByRole('button', { name: '保存开通' }).focus()
      await press('Enter', 'save and verify')
      await detail.getByText('开通状态已保存并核对').waitFor()
      assert.ok(backend.repository.listModuleGrants(target.id).some(grant => grant.moduleKey === 'folio' && grant.enabled))
      await page.reload({ waitUntil: 'networkidle' })
      await waitUrl(page, target.id, 'modules')
      const savedFolio = detailFor(page, target).getByRole('checkbox', { name: 'Folio', exact: true })
      assert.equal(await savedFolio.isChecked(), true)
      await savedFolio.scrollIntoViewIfNeeded()
      await run.capture(page, 'r1-passauth-mobile-keyboard-saved-detail')
      await page.keyboard.press('Escape')
      result.keyboardSteps.push({ key: 'Escape', stage: 'close detail' })
      await page.waitForFunction(() => !new URL(location.href).searchParams.has('account'))
      assert.equal(await page.getByRole('dialog', { name: new RegExp(`账号设置：.*${target.username}`) }).count(), 0)
      result.checks.push('390px-keyboard-Enter-Space-Tab-Escape-grant-save-readback-and-close')
      await run.capture(page, 'r1-passauth-mobile-keyboard')
    })
  } finally { await service.close() }
}

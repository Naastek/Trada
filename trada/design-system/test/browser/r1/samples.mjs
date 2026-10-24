import assert from 'node:assert/strict'

const SAMPLE_APPS = ['passauth', 'folio', 'stoka', 'richer']

async function noPageOverflow(page, label) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1)
  assert.equal(overflow, false, `${label}: page-level horizontal overflow`)
}

async function folioPage(page, origin, account, folio) {
  const response = await fetch(`${folio.origin}/api/bootstrap`)
  assert.equal(response.status, 200)
  const fixture = await response.json()
  let mode = 'normal'
  await page.route('**/trada/folio/api/bootstrap', route => {
    if (mode === 'error') return route.fulfill({ status: 503, json: { message: 'R1 synthetic read-model unavailable' } })
    return route.fulfill({ json: { ...fixture, actor: {
      authUserId: account.id, username: account.username, displayName: account.displayName,
      isPlatformAdmin: account.isPlatformAdmin, role: account.isPlatformAdmin ? 'admin' : 'sales', canEdit: false,
    }, records: mode === 'empty' ? [] : fixture.records } })
  })
  await page.goto(`${origin}/?view=groups`, { waitUntil: 'networkidle' })
  const search = page.getByRole('searchbox', { name: '搜索往来集团' })
  await search.waitFor()
  await page.locator('tr.folio-table__row').filter({ hasText: 'QA-G30' }).waitFor()
  await search.fill('QA-G30')
  await page.reload({ waitUntil: 'networkidle' })
  assert.equal(await search.inputValue(), 'QA-G30')
  const row = page.locator('tr.folio-table__row').filter({ hasText: 'QA-G30' })
  await row.focus(); await row.press('Enter')
  const detail = page.getByRole('dialog', { name: '查看往来集团' })
  await detail.waitFor()
  await page.goBack(); await detail.waitFor({ state: 'hidden' })
  assert.equal(await search.inputValue(), 'QA-G30')
  await page.goForward(); await detail.waitFor()
  await page.keyboard.press('Escape'); await detail.waitFor({ state: 'hidden' })
  await page.getByRole('button', { name: '清除搜索往来集团' }).click()
  mode = 'empty'; await page.reload({ waitUntil: 'networkidle' })
  await page.getByText('暂无资料。', { exact: true }).waitFor()
  mode = 'error'; await page.reload({ waitUntil: 'networkidle' })
  await page.getByText('资料加载失败，请重试。', { exact: true }).waitFor()
  mode = 'normal'; await page.getByRole('button', { name: '重试', exact: true }).click()
  await search.waitFor(); await noPageOverflow(page, 'Folio groups')
  return ['normal-records', 'filtered-URL-reload', 'detail-history-return', 'original-empty',
    'error-state', 'in-app-retry', 'narrow-page-overflow']
}

async function stokaPage(page, origin) {
  let mode = 'normal'
  const rows = [
    { id: 'r1-wh-sh', warehouse_code: 'R1-SH', warehouse_name: 'R1 上海仓', port_name: '上海',
      region: '华东', warehouse_type: '港口大仓', status: 'active' },
    { id: 'r1-wh-gz', warehouse_code: 'R1-GZ', warehouse_name: 'R1 广州仓', port_name: '广州',
      region: '华南', warehouse_type: '港口大仓', status: 'active' },
  ]
  await page.route('**/trada/stoka/api/warehouses', route => mode === 'error'
    ? route.fulfill({ status: 503, json: { message: 'R1 synthetic warehouse read unavailable' } })
    : route.fulfill({ json: { rows: mode === 'empty' ? [] : rows } }))
  await page.goto(`${origin}/?view=warehouses`, { waitUntil: 'networkidle' })
  await page.getByRole('heading', { name: '仓库管理' }).waitFor()
  await page.getByText('R1 上海仓').waitFor()
  await page.getByRole('button', { name: '编辑业务资料' }).first().click()
  const detail = page.getByRole('dialog', { name: /业务资料/ })
  await detail.waitFor(); await page.keyboard.press('Escape'); await detail.waitFor({ state: 'hidden' })
  mode = 'empty'; await page.reload({ waitUntil: 'networkidle' })
  await page.getByRole('heading', { name: '仓库管理' }).waitFor()
  assert.equal(await page.getByText('R1 上海仓').count(), 0)
  mode = 'error'; await page.reload({ waitUntil: 'networkidle' })
  const retry = page.getByRole('button', { name: '重试', exact: true })
  await retry.waitFor(); mode = 'normal'; await retry.click()
  await page.getByText('R1 上海仓').waitFor()
  await noPageOverflow(page, 'Stoka warehouses')
  return ['normal-records', 'detail-dialog-return', 'original-empty', 'error-state',
    'in-app-retry', 'filter-not-offered-on-warehouse-list', 'narrow-page-overflow']
}

async function richerPage(page, origin) {
  let mode = 'normal'
  const rows = [{ id: 'r1-entity-sh', name: 'R1 上海主体', shortName: 'R1 上海', taxId: 'R1-TEST',
    status: 'active', createdAt: '', updatedAt: '' }]
  await page.route('**/trada/richer/api/bootstrap', route => mode === 'error'
    ? route.fulfill({ status: 503, json: { message: 'R1 synthetic Richer read unavailable' } }) : route.fallback())
  await page.route('**/trada/richer/api/own-entities', route => route.fulfill({ json: {
    ownEntities: mode === 'empty' ? [] : rows,
  } }))
  await page.goto(`${origin}/?view=masterData&subview=entities`, { waitUntil: 'networkidle' })
  const search = page.getByRole('searchbox', { name: '搜索自有主体' })
  await search.waitFor(); await page.getByText('R1 上海主体').waitFor()
  await search.fill('R1 上海')
  await page.reload({ waitUntil: 'networkidle' })
  assert.equal(await search.inputValue(), 'R1 上海')
  const link = page.getByRole('link', { name: '在 Folio 管理' })
  await link.waitFor()
  assert.match(await link.getAttribute('href'), /folio/)
  await search.fill('R1-NO-MATCH')
  await page.getByText('暂无自有主体', { exact: true }).waitFor()
  await page.getByRole('button', { name: '清除搜索自有主体' }).click()
  mode = 'empty'; await page.reload({ waitUntil: 'networkidle' })
  await page.getByText('暂无自有主体', { exact: true }).waitFor()
  mode = 'error'; await page.reload({ waitUntil: 'networkidle' })
  const retry = page.getByRole('button', { name: '重新加载', exact: true })
  await retry.waitFor(); mode = 'normal'; await retry.click()
  await search.waitFor(); await page.getByText('R1 上海主体').waitFor()
  await noPageOverflow(page, 'Richer entities')
  return ['normal-records', 'filtered-URL-reload', 'Folio-detail-link', 'filtered-empty',
    'original-empty', 'error-state', 'in-app-retry', 'narrow-page-overflow']
}

async function passauthPage(page, origin, backend) {
  let mode = 'normal'
  await page.route('**/api/passauth/accounts', route => {
    if (mode === 'empty') return route.fulfill({ json: { accounts: [] } })
    if (mode === 'error') return route.fulfill({ status: 503, json: { message: 'R1 synthetic account list unavailable' } })
    return route.fallback()
  })
  await page.goto(`${origin}/?view=permissions`, { waitUntil: 'networkidle' })
  const search = page.getByRole('searchbox', { name: '按显示名或用户名筛选' })
  await search.waitFor()
  const normal = backend.accounts.normal
  await page.getByRole('button', { name: new RegExp(`配置角色与权限：.*${normal.username}`) }).waitFor()
  await search.fill(normal.username)
  assert.equal(await page.locator('tr.account-table-row').count(), 1)
  await page.getByRole('button', { name: new RegExp(`配置角色与权限：.*${normal.username}`) }).click()
  assert.equal(new URL(page.url()).searchParams.get('account'), normal.id)
  await page.goBack()
  assert.equal(new URL(page.url()).searchParams.has('account'), false)
  mode = 'empty'; await page.reload({ waitUntil: 'networkidle' })
  await page.getByText('暂无匹配账号', { exact: true }).waitFor()
  mode = 'error'; await page.reload({ waitUntil: 'networkidle' })
  await page.getByText('R1 synthetic account list unavailable').waitFor()
  mode = 'normal'; await page.reload({ waitUntil: 'networkidle' })
  await search.waitFor()
  await noPageOverflow(page, 'PassAuth permissions')
  return ['real-local-SQLite-account-list', 'filter', 'detail-history-return', 'synthetic-empty',
    'synthetic-error', 'browser-reload-recovers-no-in-app-retry', 'narrow-page-overflow']
}

export async function runSamplePages(run, apps, backend, folio, login, installNetworkFixture) {
  const selected = SAMPLE_APPS.filter(key => apps.some(app => app.key === key))
  const suite = { suite: 'r1-workspace-samples', expectedCases: selected.length * 4,
    cases: selected, environments: '1366/390 × no-preference/reduce',
    boundary: 'PassAuth account list is real local SQLite in normal state; all other business rows and injected error/empty states are synthetic.' }
  run.report.suites.push(suite)
  for (const key of selected) {
    const app = key === 'passauth' ? 'platform' : key
    const service = await run.startVite(app)
    try {
      for (const width of [1366, 390]) for (const reducedMotion of ['no-preference', 'reduce']) {
        await run.runCase({ suite: suite.suite, app: key, role: key === 'passauth' || key === 'stoka' ? 'admin' : 'normal',
          width, reducedMotion }, async (context, result) => {
          const { account } = await login(context, backend, service.origin, key === 'passauth' || key === 'stoka' ? 'admin' : 'normal')
          await installNetworkFixture(run, context, app, service.origin, backend.origin, account, result)
          const page = await context.newPage()
          const checks = key === 'folio' ? await folioPage(page, service.origin, account, folio)
            : key === 'stoka' ? await stokaPage(page, service.origin)
              : key === 'richer' ? await richerPage(page, service.origin)
                : await passauthPage(page, service.origin, backend)
          result.checks.push(...checks)
          await run.capture(page, `r1-sample-${key}-${width}-${reducedMotion}`)
        })
      }
    } finally { await service.close() }
  }
  assert.equal(run.report.cases.filter(item => item.suite === suite.suite).length, suite.expectedCases)
}

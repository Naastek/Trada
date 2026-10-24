/** HTTP assertions use real PassAuth repository plus real Stoka internal routes. */
import assert from 'node:assert/strict'

async function jsonRequest(origin: string, path: string, options: RequestInit = {}) {
  const response = await fetch(`${origin}${path}`, options)
  let body: any = null
  try { body = await response.json() } catch { /* Non-JSON failure is reported by status. */ }
  return { status: response.status, body }
}

async function login(backend: any, role: 'admin' | 'normal') {
  const account = backend.accounts[role]
  const response = await fetch(`${backend.origin}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: account.username, password: account.password }) })
  assert.equal(response.status, 200)
  const cookie = response.headers.get('set-cookie')?.split(';', 1)[0]
  assert.ok(cookie?.startsWith('passauth_session='))
  return cookie
}

export async function runRealPermissions(run: any, backend: any, stoka: any, folio: any) {
  const suite = { suite: 'r1-real-grants-and-stoka-role', expectedCases: 1,
    real: ['PassAuth login/RBAC/grants SQLite', 'Stoka internal profile and role HTTP with pg-mem', 'Folio read-model HTTP and SQLite'],
    synthetic: ['Folio fixture authOverride only; no Folio production authentication proof'],
    uncovered: ['PostgreSQL transaction behavior', 'FormDesk/Seal/Richer role adapters', 'OAuth'] }
  run.report.suites.push(suite)
  await run.runCase({ suite: suite.suite, app: 'passauth+stoka+folio', width: 1366, reducedMotion: 'reduce' }, async (_context: any, result: any) => {
    const adminCookie = await login(backend, 'admin')
    const normalCookie = await login(backend, 'normal')
    const target = backend.accounts.target
    const grantPath = (moduleKey: string) => `/api/passauth/accounts/${encodeURIComponent(target.id)}/module-grants/${moduleKey}`
    const grantHeaders = (cookie: string) => ({ cookie, 'content-type': 'application/json' })
    const noSession = await jsonRequest(backend.origin, grantPath('folio'), { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ enabled: true }) })
    assert.equal(noSession.status, 401)
    const denied = await jsonRequest(backend.origin, grantPath('folio'), { method: 'PUT', headers: grantHeaders(normalCookie), body: JSON.stringify({ enabled: true }) })
    assert.equal(denied.status, 403)
    result.checks.push('real-anonymous-401', 'real-normal-manager-403')

    const folioGrant = await jsonRequest(backend.origin, grantPath('folio'), { method: 'PUT', headers: grantHeaders(adminCookie), body: JSON.stringify({ enabled: true }) })
    assert.equal(folioGrant.status, 200, 'Folio grant writes real PassAuth SQLite')
    const folioRead = await jsonRequest(backend.origin, `/api/passauth/accounts/${encodeURIComponent(target.id)}/module-grants`, { headers: { cookie: adminCookie } })
    assert.equal(folioRead.status, 200)
    assert.ok(folioRead.body.grants.some((grant: any) => grant.moduleKey === 'folio' && grant.enabled === true))
    const folioBootstrap = await jsonRequest(folio.origin, '/trada/folio/api/bootstrap')
    assert.equal(folioBootstrap.status, 200, 'Isolated Folio HTTP read-model fixture available')
    result.checks.push('real-folio-grant-and-readback', 'isolated-folio-read-model-http')

    const stokaGrant = await jsonRequest(backend.origin, grantPath('stoka'), { method: 'PUT', headers: grantHeaders(adminCookie), body: JSON.stringify({ enabled: true }) })
    assert.equal(stokaGrant.status, 200, 'Stoka grant must provision real internal profile first')
    const profilePath = `/internal/platform/users/${encodeURIComponent(target.id)}/permissions`
    const profile = await jsonRequest(stoka.origin, profilePath, { headers: { 'x-trada-internal-token': stoka.token } })
    assert.equal(profile.status, 200)
    assert.equal(profile.body.profile.authUserId, target.id)
    const rolePath = `/api/passauth/accounts/${encodeURIComponent(target.id)}/business-permissions/stoka/role`
    const roleChange = await jsonRequest(backend.origin, rolePath, { method: 'PUT', headers: grantHeaders(adminCookie),
      body: JSON.stringify({ confirmation: target.username, role: 'planner', status: 'active' }) })
    assert.equal(roleChange.status, 200, 'PassAuth role adapter must call Stoka internal HTTP')
    const after = await jsonRequest(stoka.origin, profilePath, { headers: { 'x-trada-internal-token': stoka.token } })
    assert.equal(after.status, 200)
    assert.equal(after.body.profile.role, 'planner')
    const stored = await stoka.pool.query('select auth_user_id, role, status from users where auth_user_id = $1', [target.id])
    assert.equal(stored.rows.length, 1)
    assert.equal(stored.rows[0].role, 'planner')
    result.checks.push('real-stoka-grant-profile-init', 'real-stoka-role-http-and-pgmem-readback')
  })
}

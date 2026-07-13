import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import request from 'supertest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp } from './createApp.js'
import { createRepository, type Repository } from './repository.js'

describe('FapiaoRule API', () => {
  let directory = ''; let repository: Repository
  beforeEach(async () => { directory = await mkdtemp(join(tmpdir(), 'fapiaorule-')); repository = createRepository({ sqlitePath: join(directory, 'rules.sqlite') }) })
  afterEach(async () => { vi.restoreAllMocks(); vi.unstubAllGlobals(); repository.close(); await rm(directory, { force: true, recursive: true }) })
  const app = () => createApp(repository, { authOverride: { authUserId: 'a-1', username: 'operator', displayName: 'Operator', isPlatformAdmin: false } })

  it('requires PassAuth and recovers browser navigation', async () => {
    await request(createApp(repository, { platformAuthMode: 'required' })).get('/api/rules/state').expect(401, { message: '请先登录 PassAuth' })
    const response = await request(createApp(repository, { platformAuthMode: 'required' })).get('/api/rules/state').set('Accept', 'text/html').expect(302)
    expect(response.headers.location).toBe('/trada/login?next=%2Ftrada%2Ffapiaorule%2F')
  })

  it('returns the standard unauthenticated JSON for an invalid PassAuth session cookie', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ message: '请先登录 PassAuth' }), { status: 401 })))
    const response = await request(createApp(repository, {
      platformAuthMode: 'required',
      platformAuthVerifyUrl: 'http://passauth.test',
      internalPlatformToken: 'internal-token',
      platformSessionCookieName: 'passauth_test',
    }))
      .get('/api/rules/state')
      .set('Cookie', 'passauth_test=deadbeef')
      .expect(401, { message: '请先登录 PassAuth' })

    expect(response.body).toEqual({ message: '请先登录 PassAuth' })
  })

  it('treats a temporary-password PassAuth session as unauthenticated', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ message: '请先修改临时密码' }), { status: 403 })))
    await request(createApp(repository, {
      platformAuthMode: 'required',
      platformAuthVerifyUrl: 'http://passauth.test',
      internalPlatformToken: 'internal-token',
      platformSessionCookieName: 'passauth_test',
    }))
      .get('/api/rules/state')
      .set('Cookie', 'passauth_test=temporary-password-session')
      .expect(401, { message: '请先登录 PassAuth' })
  })

  it('returns Seal-compatible gateway failure and logs verifier infrastructure failures', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new Error('upstream unavailable')
    }))
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    await request(createApp(repository, {
      platformAuthMode: 'required',
      platformAuthVerifyUrl: 'http://passauth.test',
      internalPlatformToken: 'internal-token',
      platformSessionCookieName: 'passauth_test',
    }))
      .get('/api/rules/state')
      .set('Cookie', 'passauth_test=session-token')
      .expect(502, { message: 'PassAuth 模块访问校验失败' })

    expect(log).toHaveBeenCalledWith(expect.stringContaining('fapiaorule.passauth_session_verification_failed'))
  })

  it('saves, validates, exports/imports, tests, and audits custom rules', async () => {
    const api = request(app())
    await api.put('/api/rules/categories').send({ name: '自定义费用', form: '费用报销', keywords: '甲，乙、甲\n 丙', note: 'note' }).expect(200)
    const state = await api.get('/api/rules/state').expect(200)
    expect(state.body.categories).toContainEqual(expect.objectContaining({ name: '自定义费用', keywords: ['甲', '乙', '丙'], is_custom: true }))
    await api.put('/api/rules/categories').send({ name: '待人工确认', keywords: ['x'] }).expect(400)
    await api.put('/api/rules/categories').send({ name: 'bad/name', keywords: ['x'] }).expect(400)
    await api.put('/api/rules/categories').send({ name: '培训费', original_name: '培训费', keywords: [] }).expect(400)
    await api.put('/api/rules/categories').send({ name: '培训的新名', original_name: '培训费', keywords: ['x'] }).expect(400)
    await api.delete('/api/rules/categories/培训费').expect(400)
    const custom = await api.get('/api/rules/export/custom').expect(200)
    expect(custom.headers['content-disposition']).toContain('attachment')
    expect(JSON.parse(custom.text).categories[0].name).toBe('自定义费用')
    await api.post('/api/rules/import').send(JSON.parse(custom.text)).expect(200)
    const result = await api.post('/api/rules/test').send({ text: '乙', filename: 'x.pdf' }).expect(200)
    expect(result.body.result.category).toBe('自定义费用')
    const audit = await api.get('/api/audit').expect(200)
    expect(audit.body.audit).toEqual(expect.arrayContaining([expect.objectContaining({ action: 'category_saved', actorAuthUserId: 'a-1' }), expect.objectContaining({ action: 'custom_rules_imported' })]))
    await api.delete('/api/rules/categories/自定义费用').expect(200)
  })

  it('resets a built-in override to its bundled rule and audits the reset', async () => {
    const api = request(app())
    const bundled = (await api.get('/api/rules/state').expect(200)).body.categories.find(
      (category: { name: string }) => category.name === '培训费',
    )
    await api.put('/api/rules/categories').send({
      name: '培训费',
      original_name: '培训费',
      form: '付款申请',
      keywords: ['覆盖关键词'],
      note: '临时覆盖',
    }).expect(200)
    expect((await api.get('/api/rules/state').expect(200)).body.categories).toContainEqual(
      expect.objectContaining({ name: '培训费', keywords: ['覆盖关键词'], overridden: true }),
    )

    const reset = await api.post('/api/rules/categories/培训费/reset').expect(200)
    expect(reset.body.categories).toContainEqual(expect.objectContaining({
      name: '培训费',
      form: bundled.form,
      keywords: bundled.keywords,
      required_attachments: bundled.required_attachments,
      overridden: false,
    }))
    expect((await api.get('/api/audit').expect(200)).body.audit).toEqual(expect.arrayContaining([
      expect.objectContaining({
        action: 'category_override_reset',
        categoryName: '培训费',
        actorAuthUserId: 'a-1',
      }),
    ]))
    await api.post('/api/rules/categories/培训费/reset').expect(400, { message: '该制度基础分类没有可恢复的覆盖。' })
  })

  it.each(['100%费用', 'A%20B'])('deletes a custom category containing literal percent text: %s', async (name) => {
    const api = request(app())
    await api.put('/api/rules/categories').send({ name, form: '费用报销', keywords: ['keyword'] }).expect(200)
    await api.delete(`/api/rules/categories/${encodeURIComponent(name)}`).expect(200, { deleted: name })
    const state = await api.get('/api/rules/state').expect(200)
    expect(state.body.categories).not.toContainEqual(expect.objectContaining({ name }))
  })

  it('protects its internal health endpoint', async () => {
    await request(app()).get('/internal/platform/health').expect(401)
    await request(app()).get('/internal/platform/health').set('x-trada-internal-token', 'dev-internal-token').expect(200, { ok: true })
  })
})

import { timingSafeEqual } from 'node:crypto'
import express from 'express'
import multer from 'multer'

import { isBrowserHtmlNavigationRequest } from '@trada/shared/httpNavigation'
import { TRADA_INTERNAL_PLATFORM_PATH, tradaAuthRecoveryPath } from '@trada/shared/runtimeTopology'

import { attachActor, requireActor, type AuthOptions, type AuthenticatedRequest } from './auth.js'
import { HttpError } from './httpError.js'
import { builtInRuleSet, classify } from './ruleEngine.js'
import type { Repository } from './repository.js'

export interface CreateAppOptions extends AuthOptions { internalPlatformToken?: string }
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 1024 * 1024 } })

function constantTimeEqual(left: string, right: string) { const a = Buffer.from(left); const b = Buffer.from(right); return a.length === b.length && timingSafeEqual(a, b) }
function requireInternalToken(request: express.Request, token: string) { if (!token || !constantTimeEqual(request.get('x-trada-internal-token') ?? '', token)) throw new HttpError(401, '内部接口认证失败') }
function stringParam(request: express.Request, key: string) { const value = request.params[key]; return Array.isArray(value) ? value[0] ?? '' : value ?? '' }
function isPlainObject(value: unknown): value is Record<string, unknown> { return Boolean(value) && typeof value === 'object' && !Array.isArray(value) }
function shouldRecover(request: express.Request, status: number) { return (status === 401 || status === 403) && isBrowserHtmlNavigationRequest({ method: request.method, accept: request.get('accept'), secFetchDest: request.get('sec-fetch-dest'), requestedWith: request.get('x-requested-with') }) }
function download(response: express.Response, filename: string, payload: unknown) { response.type('application/json; charset=utf-8'); response.attachment(filename); response.send(`${JSON.stringify(payload, null, 2)}\n`) }

export function createApp(repository: Repository, options: CreateAppOptions = {}) {
  const app = express()
  const internalToken = options.internalPlatformToken ?? 'dev-internal-token'
  app.use(express.json({ limit: '1mb' }))
  app.get(`${TRADA_INTERNAL_PLATFORM_PATH}/health`, (request, response) => { requireInternalToken(request, internalToken); repository.checkHealth(); response.json({ ok: true }) })
  app.use('/api', async (request, _response, next) => { try { await attachActor(request as AuthenticatedRequest, options); next() } catch (error) { next(error) } })

  app.get('/api/rules/state', (request, response) => {
    requireActor(request as AuthenticatedRequest)
    const custom = repository.customCategories()
    const effective = repository.effectiveRules()
    const baseNames = new Set(builtInRuleSet().categories.map((category) => category.name))
    const overriddenNames = new Set(custom.map((entry) => entry.original_name || entry.name).filter((name) => baseNames.has(name)))
    response.json({ policy: effective.policy, categories: effective.categories.map((category) => ({ ...category, is_custom: !baseNames.has(category.name), overridden: overriddenNames.has(category.name) })), ambiguous_item_rules: effective.ambiguous_item_rules, context_resolvers: effective.context_resolvers })
  })
  app.put('/api/rules/categories', (request, response) => { const actor = requireActor(request as AuthenticatedRequest); response.json({ category: repository.saveCategory(request.body, actor) }) })
  app.delete('/api/rules/categories/:name', (request, response) => { const actor = requireActor(request as AuthenticatedRequest); const name = stringParam(request, 'name'); repository.deleteCategory(name, actor); response.json({ deleted: name }) })
  app.post('/api/rules/categories/:name/reset', (request, response) => {
    const actor = requireActor(request as AuthenticatedRequest)
    repository.resetBuiltInOverride(stringParam(request, 'name'), actor)
    const custom = repository.customCategories()
    const effective = repository.effectiveRules()
    const baseNames = new Set(builtInRuleSet().categories.map((category) => category.name))
    const overriddenNames = new Set(custom.map((entry) => entry.original_name || entry.name).filter((name) => baseNames.has(name)))
    response.json({ policy: effective.policy, categories: effective.categories.map((category) => ({ ...category, is_custom: !baseNames.has(category.name), overridden: overriddenNames.has(category.name) })), ambiguous_item_rules: effective.ambiguous_item_rules, context_resolvers: effective.context_resolvers })
  })
  app.get('/api/rules/export/custom', (request, response) => { requireActor(request as AuthenticatedRequest); download(response, '自定义规则.json', { categories: repository.customCategories() }) })
  app.get('/api/rules/export/effective', (request, response) => { requireActor(request as AuthenticatedRequest); download(response, '当前有效规则.json', repository.effectiveRules()) })
  app.post('/api/rules/import', upload.single('file'), (request, response) => {
    const actor = requireActor(request as AuthenticatedRequest)
    let payload: unknown = request.body
    if (request.file) { try { payload = JSON.parse(request.file.buffer.toString('utf8')) } catch { throw new HttpError(400, '自定义规则.json 不是有效 JSON') } }
    response.json({ categories: repository.replaceCustomCategories(payload, actor) })
  })
  app.post('/api/rules/test', (request, response) => {
    requireActor(request as AuthenticatedRequest)
    const payload = isPlainObject(request.body) ? request.body : {}
    if (typeof payload.text !== 'string') throw new HttpError(400, 'text 必须是文本')
    const filename = typeof payload.filename === 'string' ? payload.filename : ''
    response.json({ result: classify(payload.text, filename, filename, repository.effectiveRules()) })
  })
  app.get('/api/audit', (request, response) => {
    requireActor(request as AuthenticatedRequest)
    response.json({ audit: repository.listAudit().map((entry) => ({ ...entry, who: { authUserId: entry.actorAuthUserId, displayName: entry.actorDisplayName }, when: entry.createdAt })) })
  })
  app.use((error: unknown, request: express.Request, response: express.Response, next: express.NextFunction) => {
    if (response.headersSent) { next(error); return }
    if (error instanceof HttpError) { if (shouldRecover(request, error.status)) { response.redirect(tradaAuthRecoveryPath('fapiaorule', error.status)); return }; response.status(error.status).json({ message: error.message }); return }
    response.status(500).json({ message: '服务器内部错误' })
  })
  return app
}

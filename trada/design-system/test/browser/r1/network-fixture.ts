/** Real PassAuth API; all business workbench reads below are explicit synthetic fixtures. */
import { createPlatformDesignModeFetch } from '../../../../../frontend/apps/platform/src/designMode.ts'
import { createFormDeskDesignModeFetch } from '../../../../../frontend/apps/formdesk/src/designMode.ts'
import { createStokaDesignModeFetch } from '../../../../../frontend/apps/stoka/src/designMode.ts'
import { createSealDesignModeFetch } from '../../../../../frontend/apps/seal/src/designMode.ts'
import { createExpensesDesignModeFetch } from '../../../../../frontend/apps/expenses/src/designMode.ts'

const factories = { platform: createPlatformDesignModeFetch, formdesk: createFormDeskDesignModeFetch,
  stoka: createStokaDesignModeFetch, seal: createSealDesignModeFetch, expenses: createExpensesDesignModeFetch }
const emptyRicherSummary = {
  scope: 'global', currency: 'CNY', estimatedRevenueAmount: '0.00', estimatedPurchaseCostAmount: '0.00',
  estimatedFreightCostAmount: '0.00', estimatedDirectCostAmount: '0.00',
  estimatedContributionMarginAmount: '0.00', estimatedContributionMarginRate: null,
  estimatedNetReceivablePosition: '0.00', executionCount: 0, generatedAt: '',
  contractAmountSummary: { count: 0, currency: 'CNY', receivableAdjustmentAmount: '0.00',
    payableAdjustmentAmount: '0.00', contributionMarginImpactAmount: '0.00', items: [] },
  portfolio: [], fullCyclePortfolio: [], marginTrend: [],
  estimatedPeakCashOccupation: { currency: 'CNY', timezone: 'Asia/Shanghai',
    dateConvention: 'confirmed_settlement_period_end_else_execution_date_then_payment_days_calendar_day_end_netting',
    coverage: 'complete', observationStartDate: null, observationEndDate: null,
    peakAmount: '0.00', peakDate: null, timeline: [], peakComponents: [],
    includedComponents: [], excludedComponents: [], warnings: [] },
}
const richBase: Record<string, unknown> = { profiles: { profiles: [] }, 'customer-groups': { customerGroups: [] },
  'business-portfolios': { businessPortfolios: [] }, parties: { parties: [] }, categories: { categories: [] },
  'own-entities': { ownEntities: [] }, products: { products: [] }, 'trade-deals': { tradeDeals: [] },
  'legal-contracts': { legalContracts: [] }, 'contract-links': { contractLinks: [] }, 'other-costs': { otherCosts: [] },
  executions: { executions: [] }, 'freight-orders': { freightOrders: [] }, 'settlement-periods': { settlementPeriods: [] },
  documents: { documents: [] }, 'reporting/summary': { summary: emptyRicherSummary },
  'input-drafts': { drafts: [] } }
const folioBase = { masterDataMode: 'read-model', catalogs: [
  ['groups', '往来集团', '集团名称'], ['entities', '往来单位', '主体名称'], ['products', '产品', '产品名称'],
  ['skus', '规格', '规格名称'], ['locations', '地点', '地点名称'],
].map(([key, label, nameField]) => ({ key, label, nameField, fields: [{ name: nameField, type: 'text' }] })),
  records: [], sync: { configured: false, running: false, lastRun: null, counts: {}, conflicts: [] } }
const knownReadGaps: Record<string, Set<string>> = {
  formdesk: new Set(['GET /trada/folio/api/deletion-notices', 'GET /trada/formdesk/api/folio-catalog', 'GET /trada/formdesk/api/master-data-preferences']),
  stoka: new Set(['GET /trada/folio/api/deletion-notices', 'GET /trada/stoka/api/inspection/risk-badges', 'GET /trada/stoka/api/data-events']),
  richer: new Set(['GET /trada/folio/api/deletion-notices']),
}
const deniedEntryPaths: Record<string, string> = {
  formdesk: '/trada/formdesk/api/bootstrap', stoka: '/trada/stoka/api/me',
  seal: '/trada/seal/api/bootstrap', expenses: '/trada/expenses/api/rules/state',
  richer: '/trada/richer/api/bootstrap', calculator: '/trada/calculator/api/bootstrap',
  folio: '/trada/folio/api/bootstrap', buttercheck: '/trada/buttercheck/api/bootstrap',
  label: '/trada/label/api/bootstrap',
}

export async function installNetworkFixture(run: any, context: any, app: string, pageOrigin: string, passauthOrigin: string, account: any, result: any,
  controls: { failFirstPassAuthLogout?: boolean; denyWorkbenchEntry?: boolean; authenticatedFolioOrigin?: string } = {}) {
  const factory = factories[app as keyof typeof factories]
  const fixtureFetch = factory?.()
  const actor = { authUserId: account.id, username: account.username, displayName: account.displayName,
    isPlatformAdmin: account.isPlatformAdmin, role: account.isPlatformAdmin ? 'admin' : 'sales', canEdit: false }
  const rich = { ...richBase,
    'reporting/summary': { summary: { ...emptyRicherSummary, scope: account.isPlatformAdmin ? 'global' : 'owner' } },
    bootstrap: { actor, capabilities: {}, businessPortfolios: [], currencies: ['CNY'], taxBasisRequired: true } }
  const folioBoot = { ...folioBase, actor }
  result.httpBoundary = { passauth: 'real local HTTP + SQLite', workbench: 'synthetic in browser route',
    ...(controls.authenticatedFolioOrigin ? { folioBootstrap: 'real local Folio HTTP + SQLite + PassAuth verification' } : {}),
    external: 'blocked' }
  result.apiCalls = []
  let passAuthLogoutAttempts = 0
  let contextClosed = false
  context.on('close', () => { contextClosed = true })
  await context.route('**/*', async (route: any) => {
    const request = route.request(), url = new URL(request.url())
    if (url.protocol === 'data:' || url.protocol === 'blob:') return route.continue()
    if (url.origin !== pageOrigin || url.protocol !== 'http:' || url.hostname !== '127.0.0.1') {
      result.unexpectedRequests.push(`${request.method()} ${url.origin}${url.pathname}`)
      return route.abort()
    }
    if (!/^\/(?:api\/|trada\/[^/]+\/api\/)/.test(url.pathname)) return route.continue()
    const path = url.pathname, method = request.method(), key = `${method} ${path}`
    const passauth = path.startsWith('/trada/passauth/api/') || (app === 'platform' && path.startsWith('/api/'))
    if (passauth) {
      if (controls.failFirstPassAuthLogout && method === 'POST' && path.endsWith('/auth/logout') && ++passAuthLogoutAttempts === 1) {
        result.apiCalls.push({ source: 'synthetic-first-logout-failure', method, path, status: 503 })
        return route.fulfill({ status: 503, json: { message: 'R1 synthetic first logout failure' } })
      }
      const backendPath = path.startsWith('/trada/passauth/') ? path.slice('/trada/passauth'.length) : path
      const target = `${passauthOrigin}${backendPath}${url.search}`
      const backendUrl = new URL(passauthOrigin)
      if (backendUrl.protocol !== 'http:' || backendUrl.hostname !== '127.0.0.1')
        throw new Error('R1 PassAuth forwarding is restricted to this run loopback backend')
      const headers = { ...request.headers() }
      delete headers.host
      delete headers.connection
      delete headers['content-length']
      delete headers['accept-encoding']
      if (headers.origin) headers.origin = passauthOrigin
      try {
        const response = await fetch(target, { method, headers,
          body: method === 'GET' || method === 'HEAD' ? undefined : request.postDataBuffer() ?? undefined,
          redirect: 'manual', signal: AbortSignal.timeout(15000) })
        const responseHeaders = Object.fromEntries(response.headers)
        const cookies = response.headers.getSetCookie()
        // Chromium's Playwright route backend splits newline-separated Set-Cookie
        // into individual headers; logout clears both session and preview cookies.
        if (cookies.length) responseHeaders['set-cookie'] = cookies.join('\n')
        delete responseHeaders['content-length']
        delete responseHeaders['content-encoding']
        delete responseHeaders['transfer-encoding']
        const body = Buffer.from(await response.arrayBuffer())
        result.apiCalls.push({ source: 'real-passauth', method, path, status: response.status,
          ...(path.endsWith('/auth/preferences/theme') ? { expectedAccount: request.headers()['x-trada-expected-account'] ?? null,
            expectedRevision: request.headers()['x-trada-theme-revision'] ?? null } : {}) })
        return await route.fulfill({ status: response.status, headers: responseHeaders, body })
      } catch (error) {
        const allPagesClosed = context.pages().length === 0 || context.pages().every((page: any) => page.isClosed())
        const closedRace = /Fetch response has been disposed|Target page, context or browser has been closed/.test(String(error))
        if (closedRace && (contextClosed || allPagesClosed)) {
          ;(result.expectedClosedRouteRaces ??= []).push({ method, path, reason: 'page/context closed during forwarding' })
          return
        }
        throw error
      }
    }
    if (controls.authenticatedFolioOrigin && app === 'folio' && method === 'GET' && path === '/trada/folio/api/bootstrap') {
      const folioUrl = new URL(controls.authenticatedFolioOrigin)
      if (folioUrl.protocol !== 'http:' || folioUrl.hostname !== '127.0.0.1' || folioUrl.pathname !== '/')
        throw new Error('R1 authenticated Folio forwarding is restricted to this run loopback backend')
      const upstream = await fetch(`${folioUrl.origin}${path}${url.search}`, {
        headers: { cookie: request.headers().cookie ?? '', accept: 'application/json' },
        redirect: 'manual', signal: AbortSignal.timeout(15000),
      })
      const body = Buffer.from(await upstream.arrayBuffer())
      result.apiCalls.push({ source: 'real-folio-auth', method, path, status: upstream.status })
      return route.fulfill({ status: upstream.status,
        headers: { 'content-type': upstream.headers.get('content-type') ?? 'application/json' }, body })
    }
    result.apiCalls.push({ source: 'synthetic-workbench', method, path })
    const fulfill = (body: unknown, status = 200) => route.fulfill({ status, json: body })
    if (controls.denyWorkbenchEntry && method === 'GET' && path === deniedEntryPaths[app]) {
      result.apiCalls.at(-1).status = 403
      result.apiCalls.at(-1).reason = 'explicit synthetic permission denial'
      return fulfill({ message: 'R1 合成无权限（403）' }, 403)
    }
    if (method === 'GET') {
      if ((app === 'stoka' || app === 'richer') && path === '/trada/folio/api/source') {
        const id = url.searchParams.get('id')
        return fulfill({ record: id ? { id, kind: url.searchParams.get('table') ?? 'unknown', fields: {} } : null,
          managedFields: [] })
      }
      if (app === 'richer' && path.startsWith('/trada/richer/api/')) {
        const suffix = path.slice('/trada/richer/api/'.length)
        if (suffix === 'reporting/contributions') return fulfill({ report: {
          mode: url.searchParams.get('mode') ?? 'estimated',
          dimension: url.searchParams.get('dimension') ?? 'customer_group',
          month: url.searchParams.get('month') ?? '2026-10',
          scope: account.isPlatformAdmin ? 'global' : 'owner', buckets: [], generatedAt: '',
        } })
        if (suffix in rich) return fulfill(rich[suffix])
      }
      if (app === 'calculator' && path === '/trada/calculator/api/bootstrap') return fulfill({ actor, calculations: [] })
      if (app === 'buttercheck' && path === '/trada/buttercheck/api/bootstrap') return fulfill({ actor, tasks: [], sessionGeneration: 1 })
      if (app === 'label') {
        if (path === '/trada/label/api/bootstrap') return fulfill({ actor })
        if (path === '/trada/label/api/template') return fulfill({ template: null, version: 0 })
        if (path === '/trada/label/api/catalog') return fulfill({ entities: [], contacts: [] })
      }
      if (app === 'folio') {
        if (path === '/trada/folio/api/bootstrap') return fulfill(folioBoot)
        if (path === '/trada/folio/api/tasks/counts') return fulfill({ counts: { pending: 0, unread: 0 } })
        if (path === '/trada/folio/api/deletion-notices') return fulfill({ notices: [], canRestore: false })
        if (path === '/trada/folio/api/projection') return fulfill({ configured: false, running: false, lastRun: null, conflicts: [] })
      }
    }
    if (app === 'buttercheck' && method === 'POST' && path === '/trada/buttercheck/api/session/start') return fulfill({ actor, tasks: [], sessionGeneration: 1 })
    if (app === 'buttercheck' && method === 'DELETE' && path === '/trada/buttercheck/api/session')
      return route.fulfill({ status: 204, body: '' })
    if (app === 'calculator' && method === 'POST' && path === '/trada/calculator/api/calculate')
      return fulfill({ result: { purchaseAmount: '0', revenueAmount: '0', purchasePrepaymentFinancingCost: '0',
        saleFinancingCost: '0', additionalCostAmount: '0', totalCostAmount: '0', profitPerUnit: '0',
        contractProfit: '0', marginRate: '0', costBreakdown: [] } })
    if (knownReadGaps[app]?.has(key)) {
      result.expectedSyntheticErrors.push({ request: key, status: 404, reason: 'historical fixture gap' })
      return fulfill({ message: 'Synthetic workbench fixture gap' }, 404)
    }
    if (fixtureFetch) {
      // Seal's browser design fixture reads window.location synchronously for its
      // optional inbox-error variant. Give that synchronous call a local URL only.
      let pending: Promise<Response>
      if (app === 'seal' && path === '/trada/seal/api/bootstrap') {
        const previousWindow = (globalThis as any).window
        ;(globalThis as any).window = { location: { search: url.search } }
        try { pending = fixtureFetch(request.url(), { method }) }
        finally {
          if (previousWindow === undefined) delete (globalThis as any).window
          else (globalThis as any).window = previousWindow
        }
      } else pending = fixtureFetch(request.url(), { method })
      let response = await pending
      if ((path.endsWith('/bootstrap') || (app === 'stoka' && path.endsWith('/me'))) && response.ok) {
        const body = await response.json()
        if (body.actor) body.actor = actor
        if (app === 'formdesk') {
          body.authUserId = account.id
          body.currentUser = { ...body.currentUser, name: account.displayName, username: account.username,
            role: account.isPlatformAdmin ? 'admin' : 'user', roleLabel: 'R1 备注' }
          if (body.authenticatedUser) body.authenticatedUser = { ...body.currentUser }
        }
        if (app === 'stoka') {
          body.user = { ...body.user, authUserId: account.id, displayName: account.displayName,
            username: account.username, role: account.isPlatformAdmin ? 'admin' : 'dashboard_viewer',
            roleLabel: 'R1 备注', isPlatformAdmin: account.isPlatformAdmin }
        }
        if (app === 'seal') {
          body.currentUser = { ...body.currentUser, authUserId: account.id, username: account.username,
            displayName: account.displayName, isPlatformAdmin: account.isPlatformAdmin,
            role: account.isPlatformAdmin ? 'admin' : 'operator', roleLabel: 'R1 备注',
            effectivePermissionKeys: account.isPlatformAdmin ? body.currentUser.effectivePermissionKeys : undefined }
          body.feishuBindings = body.feishuBindings.map((binding: any) => ({ ...binding, status: 'skipped' }))
        }
        response = new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } })
      }
      if (response.ok) return route.fulfill({ status: response.status, headers: Object.fromEntries(response.headers), body: Buffer.from(await response.arrayBuffer()) })
    }
    result.unexpectedRequests.push(key)
    return fulfill({ message: 'R1 synthetic workbench API not configured' }, 501)
  })
  if (context.routeWebSocket) await context.routeWebSocket('**/*', (socket: any) => {
    const url = new URL(socket.url())
    if (url.protocol === 'ws:' && url.hostname === '127.0.0.1' && `http://${url.host}` === pageOrigin) socket.connectToServer()
    else { result.unexpectedRequests.push(`WS ${url.origin}${url.pathname}`); socket.close() }
  })
}

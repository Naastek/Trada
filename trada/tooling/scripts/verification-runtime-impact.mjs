import { assessVerificationRisk } from './verification-risk.mjs'

// Reviewed witnesses, not a complete dependency graph or an exclusion allowlist.
// Dynamic base URLs, callbacks, and inline migrations cannot be proved by imports.
export const runtimeDependencyWitnesses = [
  { apps: ['folio', 'formdesk', 'stoka', 'richer'], kind: 'http-projection-readback',
    sources: ['backend/apps/folio/server/projectionService.ts', 'backend/apps/folio/server/consumerRoutes.ts'],
    obligations: ['independent-service-credentials', 'stable-source-identity', 'version-cas', 'historical-snapshots'] },
  { apps: ['folio', 'label'], kind: 'http-narrow-catalog',
    sources: ['backend/apps/label/server/folioCatalog.ts', 'backend/apps/folio/server/createApp.ts'],
    obligations: ['label-catalog-credentials', 'least-privilege-fields'] },
  { apps: ['folio', 'formdesk', 'stoka', 'richer'], kind: 'browser-http-notices',
    sources: ['frontend/apps/formdesk/src/App.tsx', 'frontend/apps/stoka/src/App.tsx', 'frontend/apps/richer/src/api.ts'],
    obligations: ['cross-app-grants', 'read-receipts', 'restore-authorization'] },
  { apps: ['folio'], kind: 'external-event-persistent-queue',
    sources: ['backend/apps/folio/server/index.ts', 'backend/apps/folio/server/feishuChangeInbox.ts'],
    obligations: ['verified-callback', 'idempotency', 'same-record-order', 'restart-recovery', 'database-upgrade'] },
]

// Existing protocol producers/assembly points, including those without protocol
// words in their filenames. Edges are applied only to changed source inputs.
export const namedRuntimeBoundaries = [
  { name: 'module-administration', sources: [
    'backend/apps/formdesk/server/moduleAdminRoutes.ts', 'backend/apps/formdesk/server/createApp.ts', 'backend/apps/formdesk/server/index.ts',
    'backend/apps/stoka/server/modules/platformAdminRoutes.ts', 'backend/apps/stoka/server/createApp.ts', 'backend/apps/stoka/server/index.ts',
    'backend/apps/richer/server/createApp.ts', 'backend/apps/seal/server/createApp.ts',
  ], backends: ['passauth'] },
  { name: 'folio-assembly', sources: ['backend/apps/formdesk/server/createApp.ts', 'backend/apps/stoka/server/createApp.ts', 'backend/apps/richer/server/createApp.ts'], backends: ['folio'] },
  { name: 'shared-identity', sources: [
    'backend/apps/seal/server/index.ts', 'backend/apps/seal/server/createApp.ts', 'backend/apps/seal/server/sealFeishuIdentityRoutes.ts', 'backend/apps/seal/server/feishuIntegration.ts',
    'backend/apps/expenses/server/index.ts', 'backend/apps/expenses/server/createApp.ts', 'backend/apps/expenses/server/feishuIntegration.ts', 'backend/apps/expenses/server/feishuIdentityAvailability.ts',
  ], backends: ['passauth'], packages: ['packages/feishu-identity'] },
  { name: 'feishu-event-ingress', sources: [
    'backend/apps/seal/server/sealFeishuEventRoutes.ts', 'backend/apps/seal/server/feishuIntegration.ts', 'backend/apps/seal/server/feishuStoreContracts.ts',
    'backend/apps/expenses/server/feishuRoutes.ts', 'backend/apps/expenses/server/feishuIntegration.ts',
  ], backends: ['passauth'], packages: ['backend/integrations/feishu-ingress'] },
  { name: 'shared-identity-settings-consumers', sources: ['backend/apps/seal/server/sealFeishuIdentityRoutes.ts', 'backend/apps/expenses/server/createApp.ts'], allFrontends: true },
]

export function resolveVerificationScope(candidate, manifest) {
  const active = manifest.apps.filter(app => app.runtimeEnabled !== false)
  const known = new Set(active.map(app => app.key))
  const apps = new Set(candidate.apps)
  const frontend = new Set(candidate.frontendApps ?? candidate.apps)
  const backend = new Set(candidate.backendApps ?? candidate.apps)
  const originalBackend = new Set(backend)
  const reasons = new Set(candidate.reasons)
  const packages = new Set(candidate.packageWorkspaces ?? [])
  let allFrontends = candidate.scope === 'frontend'
  const addBackend = (keys, contract) => {
    for (const key of keys) if (known.has(key)) { apps.add(key); backend.add(key) }
    reasons.add(`http-contract:${contract}`)
  }
  // One expansion from changed producers/consumers. Selecting the PassAuth
  // contract suite must never recursively select all of its consumers.
  if (originalBackend.has('folio')) addBackend(['folio', 'formdesk', 'stoka', 'richer', 'label'], 'folio-producer')
  for (const file of candidate.files) {
    if (/^backend\/apps\/(?:formdesk|stoka|richer)\/.*(?:folio|projection|deletionNotice)/i.test(file)) addBackend(['folio'], 'folio-consumer')
    if (/^backend\/apps\/label\/.*folio/i.test(file)) addBackend(['folio'], 'label-catalog')
    if (/^backend\/apps\/[^/]+\/.*(?:passauthUsers|accountPresentation|moduleAdminClient|auth\.ts|authRoutes|permissions)/i.test(file)) addBackend(['passauth'], 'passauth-consumer')
    if (file === 'backend/apps/expenses/server/createApp.ts') addBackend(['passauth'], 'account-target-validation')
  }
  for (const boundary of namedRuntimeBoundaries) if (candidate.files.some(file => boundary.sources.includes(file))) {
    addBackend(boundary.backends ?? [], boundary.name)
    for (const workspace of boundary.packages ?? []) packages.add(workspace)
    if (boundary.allFrontends) { allFrontends = true; for (const key of known) { frontend.add(key); apps.add(key) } }
  }
  const inputs = candidate.files.filter(file => !(['package.json', 'package-lock.json'].includes(file)
    && candidate.reasons.includes('root-config:dependency-and-script-analysis')))
  const risk = assessVerificationRisk(inputs, manifest)
  const coreSelectionChanged = candidate.files.some(file => /^\.github\/workflows\/verify\.yml$|^trada\/tooling\/scripts\/(?:verify-affected|scaffold-recovery-shard|verification-(?:ci-plan|runtime-impact|risk|groups|dependencies|workspaces|receipt))\.mjs$/.test(file))
  const full = candidate.scope === 'full' || risk.requiresFull || coreSelectionChanged
  const scope = full ? 'full' : allFrontends ? 'frontend' : apps.size ? 'apps' : candidate.scope
  const witnesses = runtimeDependencyWitnesses.filter(edge => edge.apps.some(key => apps.has(key)) || inputs.some(file => edge.sources.includes(file)))
  return {
    ...candidate, scope, apps: [...apps].sort(), frontendApps: [...frontend].sort(), backendApps: [...backend].sort(),
    packageWorkspaces: [...packages].sort(),
    candidateScope: candidate.scope, candidateReasons: candidate.reasons,
    reasons: [...new Set([...reasons, ...(coreSelectionChanged ? ['selection-policy-changed'] : []), ...risk.entries.flatMap(entry => entry.reasons.map(reason => `impact:${reason}:${entry.file}`))])].sort(),
    impact: { dependencyClosure: risk.dependencyClosure, inputs, witnesses,
      obligations: [...new Set([...risk.obligations, ...witnesses.flatMap(edge => edge.obligations)])].sort(),
      selectionEnabled: true, explanation: 'Formal selection uses registered ownership, package consumers and named HTTP boundaries; unknown inputs remain full.' },
  }
}

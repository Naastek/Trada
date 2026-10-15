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

export function resolveVerificationScope(candidate, manifest) {
  // Include workspace consumers reached through lockfile analysis. A narrow npm
  // graph alone does not prove that a changed consumer has no HTTP consumers.
  const inputs = [...new Set([
    ...candidate.files,
    ...(candidate.backendApps ?? []).flatMap(key => {
      const app = manifest.apps.find(app => app.key === key)
      return app ? [`${app.backend.workspace}/package.json`] : ['unknown-backend-owner']
    }),
  ])]
  const risk = assessVerificationRisk(inputs, manifest)
  const witnesses = runtimeDependencyWitnesses.filter(edge => edge.apps.some(key => candidate.apps.includes(key))
    || inputs.some(file => edge.sources.includes(file)))
  const scope = risk.requiresFull ? 'full' : candidate.scope
  return {
    ...candidate,
    scope,
    candidateScope: candidate.scope,
    candidateReasons: candidate.reasons,
    reasons: [...new Set([...candidate.reasons, ...risk.entries.flatMap(entry => entry.reasons.map(reason => `impact:${reason}:${entry.file}`))])].sort(),
    impact: { dependencyClosure: risk.dependencyClosure, inputs, witnesses, obligations: [...new Set([...risk.obligations, ...witnesses.flatMap(edge => edge.obligations)])].sort(),
      selectionEnabled: false, explanation: 'Candidate ownership is diagnostic only; unproven runtime dependencies execute the full gate.' },
  }
}

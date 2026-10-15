// Path labels explain review obligations; they do not prove dependency closure.
export const riskCategories = ['app-ui', 'app-business', 'shared-ui', 'identity', 'migration', 'release-tooling']

export function assessVerificationRisk(files, manifest) {
  const owners = manifest.apps.flatMap(app => [
    { app: app.key, side: 'frontend', prefix: `${app.frontend.workspace.replace(/^\.\//, '')}/` },
    { app: app.key, side: 'backend', prefix: `${app.backend.workspace.replace(/^\.\//, '')}/` },
  ])
  const entries = [...new Set(files)].sort().map(file => {
    const normalized = file.replaceAll('\\', '/').replace(/^\.\//, '')
    const owner = owners.find(item => normalized.startsWith(item.prefix))
    const categories = new Set()
    const reasons = []
    const obligations = new Set()
    if (/\.md$/i.test(normalized)) return { file, categories: [], reasons: ['documentation'], obligations: [] }
    if (/auth|session|permission|grant|identity|account|tenant|credential|token/i.test(normalized) || owner?.app === 'passauth') {
      categories.add('identity')
      obligations.add('authenticated-and-denied-cross-user-journeys')
      reasons.push('identity-path-requires-full')
    }
    if (/(?:migrat|drizzle|schema|seed)|\.sql$/i.test(normalized)) {
      categories.add('migration')
      obligations.add('isolated-real-database-upgrade-backup-restore')
      reasons.push('schema-or-data-path-requires-full')
    }
    if (/^(?:trada\/tooling\/|scripts\/|tooling\/|\.github\/|docs\/ops\/|trada\/docs\/ops\/)/.test(normalized) || /(?:Dockerfile|compose[^/]*\.ya?ml)$/.test(normalized)) {
      categories.add('release-tooling')
      obligations.add('tooling-and-ops-fault-matrices')
      reasons.push('tooling-or-release-path-requires-full')
    }
    if (/^(?:trada\/design-system|packages\/ui)\//.test(normalized)) {
      categories.add('shared-ui')
      obligations.add('all-runtime-frontends-and-journeys')
    }
    if (owner) categories.add(owner.side === 'frontend' ? 'app-ui' : 'app-business')
    if (/folio|consumer|binding|projection/i.test(normalized)) {
      reasons.push('cross-app-http-or-projection-contract-not-proven')
      obligations.add('producer-and-http-consumer-contracts')
    }
    if (/^(?:trada\/foundation|packages)\//.test(normalized) && !categories.has('shared-ui')) reasons.push('shared-package-consumers-require-full')
    // No reviewed closure registry exists in phase 1. Imports miss HTTP, CSS,
    // generated inputs and shell/Docker dependencies; unknown always stays full.
    reasons.push(categories.size ? 'dependency-closure-unproven' : 'unknown-owner-or-dependency')
    return { file, app: owner?.app ?? null, categories: [...categories].sort(), reasons, obligations: [...obligations].sort() }
  })
  return {
    categories: [...new Set(entries.flatMap(entry => entry.categories))].sort(),
    entries,
    requiresFull: entries.some(entry => entry.reasons.some(reason => reason !== 'documentation')),
    dependencyClosure: 'unproven',
    obligations: [...new Set(entries.flatMap(entry => entry.obligations))].sort(),
  }
}

// Compare explicitly enumerated test IDs, never infer test coverage from command names.
// This is a challenge evaluator, not release approval or a test-result adapter.
export function evaluateSelectionChallenge({ expectedIds, selectedIds, results, fullCompleted }) {
  const expected = new Set(expectedIds)
  const selected = new Set(selectedIds)
  const byId = new Map()
  const invalid = expected.size === 0 || expected.size !== expectedIds.length || selected.size !== selectedIds.length
  for (const result of results) {
    if (byId.has(result.id) || !expected.has(result.id) || !['passed', 'failed', 'skipped', 'cancelled'].includes(result.status)) return { status: 'inconclusive', missedFailures: [] }
    byId.set(result.id, result)
  }
  const missedFailures = results.filter(result => result.status === 'failed' && !selected.has(result.id)).map(result => result.id).sort()
  const incomplete = invalid || !fullCompleted || [...selected].some(id => !expected.has(id)) || [...expected].some(id => !byId.has(id) || ['skipped', 'cancelled'].includes(byId.get(id).status))
  return { status: incomplete ? 'inconclusive' : missedFailures.length ? 'missed-failure' : 'no-missed-failure-observed', missedFailures }
}

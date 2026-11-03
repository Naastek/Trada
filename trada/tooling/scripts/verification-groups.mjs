// Explicit ownership, not a blanket exemption for executable files in trada/tooling/scripts/.
// Each group has an executable acceptance plan in verify-affected.mjs. Unknown
// files still require full verification until their consumers are registered.
export const verificationGroups = {
  tooling: [
    'trada/tooling/scripts/verification-ci-plan.mjs',
    'trada/tooling/scripts/verification-ci-plan.test.mjs',
    'trada/tooling/scripts/verification-workspaces.mjs',
    'trada/tooling/scripts/scaffold-recovery-shard.mjs',
    'trada/tooling/scripts/scaffold-recovery-shard.test.mjs',
    'trada/tooling/scripts/verification-receipt.mjs',
    'trada/tooling/scripts/verification-receipt.test.mjs',
    'trada/tooling/scripts/verification-workspaces.test.mjs',
    'trada/tooling/scripts/verification-runtime-impact.mjs',
    'trada/tooling/scripts/verification-runtime-impact.test.mjs',
    'trada/tooling/scripts/verify-affected.mjs',
    'trada/tooling/scripts/verify-affected.test.mjs',
    'trada/tooling/scripts/verification-groups.mjs',
    'trada/tooling/scripts/verification-dependencies.mjs',
    'trada/tooling/scripts/verification-dependencies.test.mjs',
    'trada/tooling/scripts/verification-prototypes.mjs',
    'trada/tooling/scripts/verification-prototypes.test.mjs',
    'trada/tooling/scripts/github-actions.test.mjs',
    '.github/workflows/verify.yml',
    '.github/workflows/prebuilt-release.yml',
    '.github/workflows/deploy-protocol.yml',
  ],
  ops: [
    'trada/tooling/scripts/ops/folio-read-model-cutover.mjs',
    'trada/tooling/scripts/ops/folio-read-model-cutover.test.mjs',
    'trada/tooling/scripts/ops/folio-read-model-deploy.sh',
    'trada/tooling/scripts/ops/folio-read-model-deploy.test.mjs',
    'trada/tooling/scripts/ops/folio-release-retention.mjs',
    'trada/tooling/scripts/ops/folio-release-retention.test.mjs',
    'trada/tooling/scripts/ops/folio-read-model-probe.mjs',
    'trada/tooling/scripts/ops/folio-read-model-probe.test.mjs',
    'trada/tooling/scripts/ops/folio-runtime-fence.mjs',
    'trada/tooling/scripts/ops/folio-runtime-fence.test.mjs',
    'trada/tooling/scripts/ops/public-static-files.mjs',
    'trada/tooling/scripts/ops/public-static-files.d.mts',
    'trada/tooling/scripts/ops/public-static-files.test.mjs',
    'trada/tooling/scripts/ops/stoka-projection-lock.py',
    'trada/tooling/scripts/ops/stoka-projection-lock.test.py',
    'trada/tooling/scripts/ops/stoka-projection-lock.test.mjs',

    'trada/tooling/scripts/ops/tooling-release-state.mjs',
    'trada/tooling/scripts/ops/tooling-release-state.test.mjs',
    'trada/tooling/scripts/diagnostics/prebuilt-rehearsal.py',
    'trada/tooling/scripts/diagnostics/prebuilt-runtime.py',
    'trada/tooling/scripts/ops/prebuilt-container-bundle.py',
    'trada/tooling/scripts/ops/build-prebuilt-container-bundle.py',
    'trada/tooling/scripts/ops/prebuilt-container-bundle.test.py',
    'trada/tooling/scripts/ops/prebuilt-container-bundle.test.mjs',
    'trada/tooling/scripts/release/build-container-release.mjs',
    'trada/tooling/scripts/ops/app-release-backups.test.mjs',
    'trada/tooling/scripts/ops/app-release-build.mjs',
    'trada/tooling/scripts/ops/app-release-build.test.mjs',
    'trada/tooling/scripts/ops/app-release-containers.test.mjs',
    'trada/tooling/scripts/ops/app-release-maintenance.test.mjs',
    'trada/tooling/scripts/ops/app-release-bundle.mjs',
    'trada/tooling/scripts/ops/app-release-bundle.test.mjs',
    'trada/tooling/scripts/ops/app-release-plan.mjs',
    'trada/tooling/scripts/ops/release-dependency-context.mjs',
    'trada/tooling/scripts/ops/release-dependency-context.test.mjs',
    'trada/tooling/scripts/ops/app-release-plan.test.mjs',
    'trada/tooling/scripts/ops/app-release-runtime.mjs',
    'trada/tooling/scripts/ops/app-release-runtime.test.mjs',
    'trada/tooling/scripts/ops/container-runtime-proof.mjs',
    'trada/tooling/scripts/ops/container-runtime-proof.test.mjs',
    'trada/tooling/scripts/ops/full-release-containers.test.mjs',
    'trada/tooling/scripts/ops/app-release-schema.mjs',
    'trada/tooling/scripts/ops/app-release-schema.test.mjs',
    'trada/tooling/scripts/ops/backup-integrity.mjs',
    'trada/tooling/scripts/ops/backup-content-store.py',
    'trada/tooling/scripts/ops/backup-content-adapters.py',
    'trada/tooling/scripts/ops/backup-content-store.test.py',
    'trada/tooling/scripts/ops/backup-content-store.test.mjs',
    'trada/tooling/scripts/ops/create-app-maintenance-nginx.mjs',
    'trada/tooling/scripts/ops/create-app-maintenance-nginx.test.mjs',
    'trada/tooling/scripts/ops/create-deploy-backups.mjs',
    'trada/tooling/scripts/ops/create-trada-maintenance-nginx.mjs',
    // Standalone erasure CLI: test:ops:core owns test:delete-auth, including
    // current App schema/FK contracts. Runtime PassAuth source remains full.
    'trada/tooling/scripts/ops/delete-auth-user.mjs',
    'trada/tooling/scripts/ops/delete-auth-user.test.mjs',
    'trada/tooling/scripts/ops/deploy-app-remote.sh',
    'trada/tooling/scripts/ops/deploy-app-remote.test.mjs',
    'trada/tooling/scripts/ops/deploy-frontend-remote.sh',
    'trada/tooling/scripts/ops/deploy-frontend-remote.test.mjs',
    'trada/tooling/scripts/ops/deploy-production-remote.sh',
    'trada/tooling/scripts/ops/deploy-production.sh',
    'trada/tooling/scripts/ops/deploy-production.test.mjs',
    'trada/tooling/scripts/ops/frontend-release-artifacts.mjs',
    'trada/tooling/scripts/ops/frontend-release-artifacts.test.mjs',
    'trada/tooling/scripts/ops/frontend-release-build.mjs',
    'trada/tooling/scripts/ops/frontend-release-build.test.mjs',
    'trada/tooling/scripts/ops/frontend-release-plan.mjs',
    'trada/tooling/scripts/ops/frontend-release-plan.test.mjs',
    'trada/tooling/scripts/ops/install-nginx-config.sh',
    'trada/tooling/scripts/ops/install-nginx-config.test.mjs',
    'trada/tooling/scripts/ops/verify-forward-compatible-schema.mjs',
    'trada/tooling/scripts/ops/verify-preserved-nginx-locations.mjs',
    'trada/tooling/scripts/ops/verify-seal-production-layout.mjs',
    'trada/tooling/scripts/release/resolve-release-metadata.mjs',
    'trada/tooling/scripts/release/resolve-release-metadata.d.mts',
  ],
}

// Compatibility entries preserve the same explicit check owner as their canonical implementation.
for (const files of Object.values(verificationGroups)) {
  files.push(...files.filter((file) => file.startsWith('trada/tooling/scripts/')).map((file) => file.slice('trada/tooling/'.length)))
}

export const prototypes = {
  'user-guide': {
    root: 'docs/prototypes/user-guide',
    config: 'docs/prototypes/user-guide/vite.config.mjs',
    files: ['index.html', 'main.tsx', 'model.ts', 'style.css', 'vite.config.mjs'],
  },
}

export function groupForFile(file) {
  return Object.entries(verificationGroups).find(([, files]) => files.includes(file))?.[0]
}

export function prototypeForFile(file) {
  return Object.entries(prototypes).find(([, project]) =>
    project.files.some((name) => file === `${project.root}/${name}`))?.[0]
}

// Root scripts need semantic classification: adding an ops test is not an
// update to Node, TypeScript, Vite, or a runtime dependency. Unregistered script
// changes remain full-scope, including build, lifecycle, and deployment entries.
function testCommand(command) {
  if (typeof command !== 'string') return null
  const match = /^(node --test(?: --test-concurrency=1)?) ([a-zA-Z0-9_./ -]+)$/.exec(command)
  if (!match) return null
  const files = match[2].split(' ')
  if (files.some((file) => !file.endsWith('.test.mjs') || file.startsWith('-'))) return null
  return { prefix: match[1], files }
}

function isSubsequence(before, after) {
  let index = 0
  for (const value of after) if (before[index] === value) index += 1
  return index === before.length
}

function expandsTestCommand(before, after, group) {
  const original = testCommand(before)
  const candidate = testCommand(after)
  if (!original || !candidate || original.prefix !== candidate.prefix) return false
  return isSubsequence(original.files, candidate.files)
    && candidate.files.every((file) => original.files.includes(file) || verificationGroups[group].includes(file))
}

function addsKnownCommand(command, group, scripts) {
  const tests = testCommand(command)
  if (tests) return tests.files.every((file) => verificationGroups[group].includes(file))
  // A new ops sub-suite can be inserted in test:ops:core. Validate its body,
  // not just its name; "npm run ..." must never point at a new no-op.
  if (group === 'ops' && ['npm run test:ops:app', 'npm run test:ops:frontend'].includes(command)) {
    const body = testCommand(scripts[command.slice('npm run '.length)])
    return !!body && body.files.every((file) => verificationGroups.ops.includes(file))
  }
  return false
}

function onlyAddsChecks(before, after, group, scripts) {
  if (typeof after !== 'string' || /[\r\n]/.test(after)) return false
  if (before === undefined) return addsKnownCommand(after, group, scripts)
  if (typeof before !== 'string') return false
  const original = before.split(' && ')
  const candidate = after.split(' && ')
  let index = 0
  for (const command of candidate) {
    if (command === original[index] || expandsTestCommand(original[index], command, group)) index += 1
    else if (!addsKnownCommand(command, group, scripts)) return false
  }
  return index === original.length
}

export function analyzeRootScripts(basePackage, headPackage) {
  if (!basePackage || !headPackage) return { groups: [], unsafe: ['invalid-package'] }
  const before = basePackage.scripts ?? {}
  const after = headPackage.scripts ?? {}
  if (typeof before !== 'object' || Array.isArray(before) || typeof after !== 'object' || Array.isArray(after)) return { groups: [], unsafe: ['invalid-scripts'] }
  const groups = new Set()
  const unsafe = []
  for (const name of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (before[name] === after[name]) continue
    const group = ['test:ops:core', 'test:ops:frontend', 'test:ops:app'].includes(name)
      ? 'ops' : name === 'test:tooling' ? 'tooling' : null
    if (!group || !onlyAddsChecks(before[name], after[name], group, after)) unsafe.push(name)
    else groups.add(group)
  }
  return { groups: [...groups].sort(), unsafe: unsafe.sort() }
}

export function groupsForRootScripts(basePackage, headPackage) {
  const result = analyzeRootScripts(basePackage, headPackage)
  return result.unsafe.length ? null : result.groups
}

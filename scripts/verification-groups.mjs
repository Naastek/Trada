// Explicit ownership, not a blanket exemption for executable files in scripts/.
// Each group has an executable acceptance plan in verify-affected.mjs. Unknown
// files still require full verification until their consumers are registered.
export const verificationGroups = {
  tooling: [
    'scripts/verify-affected.mjs',
    'scripts/verify-affected.test.mjs',
    'scripts/verification-groups.mjs',
    'scripts/verification-dependencies.mjs',
    'scripts/verification-dependencies.test.mjs',
    'scripts/verification-prototypes.mjs',
    'scripts/verification-prototypes.test.mjs',
    'scripts/github-actions.test.mjs',
    '.github/workflows/verify.yml',
  ],
  ops: [
    'scripts/ops/app-release-backups.test.mjs',
    'scripts/ops/app-release-build.mjs',
    'scripts/ops/app-release-build.test.mjs',
    'scripts/ops/app-release-containers.test.mjs',
    'scripts/ops/app-release-maintenance.test.mjs',
    'scripts/ops/app-release-plan.mjs',
    'scripts/ops/app-release-plan.test.mjs',
    'scripts/ops/app-release-runtime.mjs',
    'scripts/ops/app-release-runtime.test.mjs',
    'scripts/ops/app-release-schema.mjs',
    'scripts/ops/app-release-schema.test.mjs',
    'scripts/ops/backup-integrity.mjs',
    'scripts/ops/create-app-maintenance-nginx.mjs',
    'scripts/ops/create-app-maintenance-nginx.test.mjs',
    'scripts/ops/create-deploy-backups.mjs',
    'scripts/ops/create-trada-maintenance-nginx.mjs',
    // Standalone erasure CLI: test:ops:core owns test:delete-auth, including
    // current App schema/FK contracts. Runtime PassAuth source remains full.
    'scripts/ops/delete-auth-user.mjs',
    'scripts/ops/delete-auth-user.test.mjs',
    'scripts/ops/deploy-app-remote.sh',
    'scripts/ops/deploy-app-remote.test.mjs',
    'scripts/ops/deploy-frontend-remote.sh',
    'scripts/ops/deploy-frontend-remote.test.mjs',
    'scripts/ops/deploy-production-remote.sh',
    'scripts/ops/deploy-production.sh',
    'scripts/ops/deploy-production.test.mjs',
    'scripts/ops/frontend-release-artifacts.mjs',
    'scripts/ops/frontend-release-artifacts.test.mjs',
    'scripts/ops/frontend-release-build.mjs',
    'scripts/ops/frontend-release-build.test.mjs',
    'scripts/ops/frontend-release-plan.mjs',
    'scripts/ops/frontend-release-plan.test.mjs',
    'scripts/ops/install-nginx-config.sh',
    'scripts/ops/install-nginx-config.test.mjs',
    'scripts/ops/verify-forward-compatible-schema.mjs',
    'scripts/ops/verify-preserved-nginx-locations.mjs',
    'scripts/ops/verify-seal-production-layout.mjs',
    'scripts/release/github-actions-pr-merge.test.mjs',
    'scripts/release/resolve-release-metadata.mjs',
    'scripts/release/resolve-release-metadata.d.mts',
  ],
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

import assert from 'node:assert/strict'
import test from 'node:test'
import { classifyChangedFiles, createVerificationPlan, loadAppManifest } from './verify-affected.mjs'
import { resolveVerificationScope, runtimeDependencyWitnesses } from './verification-runtime-impact.mjs'
import { existsSync } from 'node:fs'

const manifest = loadAppManifest()
for (const file of [
  'backend/apps/richer/server/businessRoutes.ts',
  'backend/apps/folio/server/repository.ts', // Inline DDL; no migration filename.
  'backend/apps/label/server/folioCatalog.ts',
  'frontend/apps/stoka/src/components/FolioSourceLink.tsx',
  'frontend/apps/richer/src/api.ts',
  'backend/apps/stoka/drizzle/unknown.sql',
  'frontend/apps/richer/src/new-file.tsx',
  'backend/apps/richer/server/new-file.test.ts', // No independent discovery proof.
]) test(`unproven runtime impact runs the full gate: ${file}`, () => {
  const candidate = classifyChangedFiles([file], manifest)
  const effective = resolveVerificationScope(candidate, manifest)
  assert.equal(effective.candidateScope, candidate.scope)
  assert.equal(effective.scope, 'full')
  assert.equal(effective.impact.selectionEnabled, false)
  assert.ok(createVerificationPlan(effective, manifest).some(([, args]) => args.includes('verify:full')))
})

test('mixed shared UI and backend, renamed unknown inputs, and dependency consumers cannot hide behind ownership', () => {
  for (const files of [
    ['trada/design-system/src/form.tsx', 'backend/apps/richer/server/businessRoutes.ts'],
    ['backend/apps/folio/server/old.ts', 'new-location/runtime.ts'],
    ['package-lock.json'],
  ]) assert.equal(resolveVerificationScope(classifyChangedFiles(files, manifest), manifest).scope, 'full')
  const expanded = resolveVerificationScope({ ...classifyChangedFiles(['README.md'], manifest), backendApps: ['label'] }, manifest)
  assert.equal(expanded.scope, 'full')
  assert.ok(expanded.impact.inputs.includes('backend/apps/label/package.json'))
})

test('known cross-app witnesses include Label as well as projection consumers without claiming completeness', () => {
  const result = resolveVerificationScope(classifyChangedFiles(['backend/apps/folio/server/createApp.ts'], manifest), manifest)
  assert.ok(result.impact.witnesses.some(edge => edge.apps.includes('label')))
  assert.ok(result.impact.witnesses.some(edge => ['formdesk', 'stoka', 'richer'].every(key => edge.apps.includes(key))))
  assert.equal(result.impact.dependencyClosure, 'unproven')
  for (const edge of runtimeDependencyWitnesses) for (const source of edge.sources) assert.ok(existsSync(source), source)
})

test('documentation retains the existing policy without inventing runtime closure', () => {
  const result = resolveVerificationScope(classifyChangedFiles(['README.md'], manifest), manifest)
  assert.equal(result.scope, 'docs')
  assert.equal(result.impact.dependencyClosure, 'unproven')
})

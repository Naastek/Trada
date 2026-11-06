import { test } from 'node:test'
import assert from 'node:assert/strict'
import { migrationReviewInputs } from './reviewed-migration-release.mjs'

test('migration review requires explicit coverage of every changed backend input', () => {
  const manifest = { apps: [{ runtimeEnabled: true, backend: { workspace: 'backend/apps/folio' } }] }
  const baseline = { files: { 'backend/apps/folio/server/a.ts': 'old', 'backend/apps/folio/README.md': 'old' } }
  const candidate = { files: { 'backend/apps/folio/server/a.ts': 'new', 'backend/apps/folio/server/b.ts': 'new', 'backend/apps/folio/README.md': 'new' } }
  assert.deepEqual(migrationReviewInputs(baseline, candidate, manifest), ['backend/apps/folio/README.md', 'backend/apps/folio/server/a.ts', 'backend/apps/folio/server/b.ts'])
})

import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, readdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { writeSchemaFixture } from './deploy-production-fixtures.mjs'
import { createMigrationReviewedReceipt, retainedBlobReader, validateMigrationReviewedReceipt } from './reviewed-migration-release.mjs'

async function inventory(root, commit) {
  const files = {}
  async function walk(dir, prefix = '') {
    for (const ent of await readdir(dir, { withFileTypes: true })) {
      const name = prefix + ent.name
      if (ent.isDirectory()) await walk(path.join(dir, ent.name), name + '/')
      else { const bytes = await readFile(path.join(dir, ent.name)); files[name] = '100644:' + createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex') }
    }
  }
  await walk(root)
  return { schemaVersion: 1, commit, files, nginxHash: 'sha256:' + '0'.repeat(64) }
}

test('receipt binds explicit paths, source bytes, inventory, purpose and rerun schema', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-migration-receipt-'))
  try {
    const before = path.join(root, 'before'), after = path.join(root, 'after')
    await writeSchemaFixture(before); await writeSchemaFixture(after)
    const sql = 'backend/apps/stoka/drizzle/0002_add.sql'
    await writeFile(path.join(after, sql), 'CREATE TABLE "extra" ("id" text PRIMARY KEY NOT NULL);\n')
    const a = await inventory(before, 'a'.repeat(40)), b = await inventory(after, 'b'.repeat(40))
    const manifest = { apps: [{ runtimeEnabled: true, backend: { workspace: 'backend/apps/stoka' } }] }
    const readers = [retainedBlobReader([before]), retainedBlobReader([after])]
    const make = inputs => createMigrationReviewedReceipt(a.commit, a, b, manifest, inputs, readers, process.cwd())
    assert.throws(() => make([]), /explicitly include/)
    const receipt = make([sql])
    assert.equal(receipt.proof.additions[0].database, 'stoka')
    assert.deepEqual(validateMigrationReviewedReceipt(receipt, a.commit, a, b, manifest, readers, process.cwd()), [sql])
    assert.throws(() => validateMigrationReviewedReceipt({ ...receipt, purpose: 'folio-primary' }, a.commit, a, b, manifest, readers, process.cwd()), /purpose/)
    assert.throws(() => validateMigrationReviewedReceipt(receipt, 'c'.repeat(40), a, b, manifest, readers, process.cwd()), /does not match/)
    await writeFile(path.join(after, sql), 'DROP TABLE "users";\n')
    assert.throws(() => validateMigrationReviewedReceipt(receipt, a.commit, a, b, manifest, readers, process.cwd()), /drifted/)
    const bad = await inventory(after, b.commit)
    assert.throws(() => createMigrationReviewedReceipt(a.commit, a, bad, manifest, [sql], readers, process.cwd()), /drop|unsafe|forward/i)
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('remote source planner reruns migration proof and rejects stale effective source', async () => {
  const { selectReviewedFullPlan } = await import('./frontend-release-artifacts.mjs')
  const manifest = JSON.parse(await readFile(new URL('../../../foundation/shared/src/app-manifest.json', import.meta.url)))
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-migration-gate-'))
  try {
    const before = path.join(root, 'runtime'), after = path.join(root, 'candidate')
    await writeSchemaFixture(before); await writeSchemaFixture(after)
    const sql = 'backend/apps/stoka/drizzle/0002_add.sql'
    await writeFile(path.join(after, sql), 'CREATE TABLE "extra" ("id" text PRIMARY KEY NOT NULL);\n')
    await mkdir(path.join(after, 'trada/foundation/shared/src'), { recursive: true })
    await writeFile(path.join(after, 'trada/foundation/shared/src/app-manifest.json'), JSON.stringify(manifest))
    await mkdir(path.join(before, 'trada/foundation/shared/src'), { recursive: true })
    await writeFile(path.join(before, 'trada/foundation/shared/src/app-manifest.json'), JSON.stringify(manifest))
    const a = await inventory(before, 'a'.repeat(40)), b = await inventory(after, 'b'.repeat(40))
    const { createRequire } = await import('node:module')
    const tsEntry = createRequire(import.meta.url).resolve('typescript/package.json')
    await mkdir(path.join(before, 'node_modules'))
    await symlink(path.dirname(tsEntry), path.join(before, 'node_modules/typescript'))
    const readers = [retainedBlobReader([before]), retainedBlobReader([after])]
    const receipt = createMigrationReviewedReceipt(a.commit, a, b, manifest, [sql], readers, process.cwd())
    for (const [dir, inv] of [[before, a], [after, b]]) {
      await writeFile(path.join(dir, '.trada-source.json'), JSON.stringify(inv))
      await writeFile(path.join(dir, '.trada-release.json'), JSON.stringify({ source: { commit: inv.commit, dirty: false } }))
    }
    const file = path.join(root, 'receipt.json'); await writeFile(file, JSON.stringify(receipt))
    const state = path.join(root, 'frontend-source.json')
    const gate = () => selectReviewedFullPlan(before, after, state, b.commit, file, 'stoka', before)
    assert.equal(gate().reviewPurpose, 'forward-migration')
    await writeFile(path.join(after, sql), 'DROP TABLE users;\n')
    assert.throws(gate, /drifted/)
    await writeFile(path.join(after, sql), 'CREATE TABLE "extra" ("id" text PRIMARY KEY NOT NULL);\n')
    await writeFile(path.join(before, '.trada-source.json'), JSON.stringify({ ...a, nginxHash: 'sha256:' + '1'.repeat(64) }))
    assert.throws(gate, /does not match/)
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('a real tools-only overlay invalidates an earlier migration receipt', async () => {
  const { commitToolingState } = await import('./tooling-release-state.mjs')
  const { readEffectiveSourceState } = await import('./frontend-release-artifacts.mjs')
  const manifest = JSON.parse(await readFile(new URL('../../../foundation/shared/src/app-manifest.json', import.meta.url)))
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'trada-migration-tools-')))
  try {
    const deploy = path.join(root, 'deploy'), before = path.join(deploy, 'releases/runtime'), after = path.join(deploy, 'releases/candidate')
    await writeSchemaFixture(before); await writeSchemaFixture(after)
    const tool = 'trada/tooling/scripts/ops/example.mjs', sql = 'backend/apps/stoka/drizzle/0002_add.sql'
    for (const dir of [before, after]) await mkdir(path.dirname(path.join(dir, tool)), {recursive:true})
    await writeFile(path.join(before, tool), 'old tool'); await writeFile(path.join(after, tool), 'new tool')
    await writeFile(path.join(after, sql), 'CREATE TABLE "extra" ("id" text PRIMARY KEY NOT NULL);\n')
    const a = await inventory(before, 'a'.repeat(40)), b = await inventory(after, 'b'.repeat(40))
    const readers = [retainedBlobReader([before]), retainedBlobReader([after])]
    const receipt = createMigrationReviewedReceipt(a.commit, a, b, manifest, [sql], readers, process.cwd())
    for (const [dir, inv] of [[before,a],[after,b]]) {
      await writeFile(path.join(dir, '.trada-source.json'), JSON.stringify(inv))
      await writeFile(path.join(dir, '.trada-release.json'), JSON.stringify({source:{commit:inv.commit,dirty:false}}))
    }
    commitToolingState(deploy, before, after, b.commit)
    const effective = readEffectiveSourceState(before, path.join(deploy, 'frontend-source.json')).baseline
    assert.notEqual(effective.files[tool], a.files[tool])
    assert.throws(() => validateMigrationReviewedReceipt(receipt, a.commit, effective, b, manifest, readers, process.cwd()), /does not match/)
  } finally { await rm(root, { recursive:true, force:true }) }
})

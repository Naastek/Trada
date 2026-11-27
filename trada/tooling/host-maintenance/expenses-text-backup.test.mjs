import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
const verifier = new URL('./verify-backup-manifest.mjs', import.meta.url)
for (const textOnly of [false, true]) {
  test(`daily backup validates ${textOnly ? 'text-only' : 'legacy mixed'} coverage without weakening other Apps`, async () => {
    const tmp = await mkdtemp(path.join(os.tmpdir(), 'trada-text-backup-'))
    const root = path.join(tmp, 'daily-20261108-v4')
    const richer = 'trada-richer-daily-20261108'
    await mkdir(path.join(root, richer), { recursive: true, mode: 0o700 })
    const files = new Map(['passauth.sqlite', 'formdesk.sqlite', 'seal.sqlite', 'expenses.sqlite',
      'calculator.sqlite', 'folio.sqlite', 'label.sqlite', 'buttercheck.sqlite', 'stoka.dump', 'seal-files.tar.gz',
      ...['database.dump', 'attachments.tar', 'attachments-manifest.json', 'backup-manifest.json'].map(name => `${richer}/${name}`)]
      .map(name => [name, `fixture-${name}`]))
    if (!textOnly) files.set('expenses-uploads.tar.gz', 'legacy attachment bytes')
    files.set('metadata.env', 'policy_version=4\nproject=trada\nkind=daily\nretention_key=trada:daily:20261108\ncreated_at=2026-11-08T12:00:00+00:00\nsource_release=123456789abc-20261108T120000Z-123\ncomponents=passauth,formdesk,seal,expenses,calculator,folio,label,buttercheck,stoka-postgresql,richer-postgresql,richer-attachments\nfeishu_identity_state=disabled-uninitialized\n' + (textOnly ? 'expenses_attachments=excluded\n' : ''))
    const run = () => spawnSync(process.execPath, [verifier.pathname, 'daily-trada', root], { encoding: 'utf8' })
    try {
      for (const [name, contents] of files) await writeFile(path.join(root, name), contents, { mode: 0o600 })
      await writeFile(path.join(root, 'SHA256SUMS'), [...files].map(([name, contents]) => `${createHash('sha256').update(contents).digest('hex')}  ${name}\n`).join(''), { mode: 0o600 })
      assert.equal(run().status, 0, run().stderr)
      await rm(path.join(root, 'formdesk.sqlite'))
      assert.notEqual(run().status, 0)
      await writeFile(path.join(root, 'formdesk.sqlite'), files.get('formdesk.sqlite'), { mode: 0o600 })
      if (textOnly) {
        await writeFile(path.join(root, 'expenses-uploads.tar.gz'), 'must not be retained', { mode: 0o600 })
        assert.notEqual(run().status, 0)
      } else {
        await rm(path.join(root, 'expenses-uploads.tar.gz'))
        assert.notEqual(run().status, 0)
      }
    } finally { await rm(tmp, { recursive: true, force: true }) }
  })
}

test('trada checkpoint verifier accepts Core PG folio.sql and pacta.sql manifests', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'trada-corepg-checkpoint-'))
  const releaseId = '8fcb9222ad89-20261127T101922Z-89875'
  const root = path.join(tmp, releaseId)
  await mkdir(root, { recursive: true, mode: 0o700 })
  try {
    const folioBytes = Buffer.from('-- PostgreSQL database dump\n-- folio\n')
    const pactaBytes = Buffer.from('-- PostgreSQL database dump\n-- pacta\n')
    await writeFile(path.join(root, 'folio.sql'), folioBytes, { mode: 0o600 })
    await writeFile(path.join(root, 'pacta.sql'), pactaBytes, { mode: 0o600 })
    const manifest = {
      schemaVersion: 2,
      operation: `app-deploy:${releaseId}`,
      artifacts: {
        folio: {
          databaseIdentity: 'folio',
          format: 'postgresql-plain',
          schemaIdentity: 'folio-core-pg-v1',
          source: 'folio-postgres',
          sha256: createHash('sha256').update(folioBytes).digest('hex'),
          sizeBytes: folioBytes.length,
          filename: 'folio.sql',
        },
        pacta: {
          databaseIdentity: 'pacta',
          format: 'postgresql-plain',
          schemaIdentity: 'pacta-core-pg-v1',
          source: 'pacta-postgres',
          sha256: createHash('sha256').update(pactaBytes).digest('hex'),
          sizeBytes: pactaBytes.length,
          filename: 'pacta.sql',
        },
      },
    }
    await writeFile(path.join(root, 'backup-manifest.json'), JSON.stringify(manifest), { mode: 0o600 })
    const result = spawnSync(process.execPath, [verifier.pathname, 'trada', root], { encoding: 'utf8' })
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, /\|app\|folio,pacta\|/)
  } finally { await rm(tmp, { recursive: true, force: true }) }
})

test('policy v6 daily backup validates uncompressed seal-files.tar and single Core PG dump without duplicate core.dump', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'trada-v6-daily-'))
  const root = path.join(tmp, 'daily-20261127-v6')
  const richer = 'trada-richer-daily-20261127'
  await mkdir(path.join(root, richer), { recursive: true, mode: 0o700 })
  const files = new Map([
    'passauth.sqlite', 'formdesk.sqlite', 'seal.sqlite', 'expenses.sqlite',
    'calculator.sqlite', 'label.sqlite', 'buttercheck.sqlite',
    'folio-attachments.tar.gz', 'seal-files.tar',
    ...['database.dump', 'attachments.tar', 'attachments-manifest.json', 'backup-manifest.json'].map(name => `${richer}/${name}`),
  ].map(name => [name, `fixture-${name}`]))
  files.set('metadata.env',
    'policy_version=6\nproject=trada\nkind=daily\nretention_key=trada:daily:20261127\n' +
    'created_at=2026-11-27T19:00:00+08:00\nsource_release=8fcb9222ad89-20261127T101922Z-89875\n' +
    'components=passauth,formdesk,seal,expenses,calculator,label,buttercheck,folio-postgresql,folio-attachments,stoka-postgresql,richer-postgresql,richer-attachments\n' +
    'feishu_identity_state=disabled-uninitialized\nexpenses_attachments=excluded\n')
  const run = () => spawnSync(process.execPath, [verifier.pathname, 'daily-trada', root], { encoding: 'utf8' })
  try {
    for (const [name, contents] of files) await writeFile(path.join(root, name), contents, { mode: 0o600 })
    await writeFile(path.join(root, 'SHA256SUMS'), [...files].map(([name, contents]) => `${createHash('sha256').update(contents).digest('hex')}  ${name}\n`).join(''), { mode: 0o600 })
    const ok = run()
    assert.equal(ok.status, 0, ok.stderr)
    assert.match(ok.stdout, /^verified\|trada-daily\|20261127\|v6\|disabled-uninitialized\n$/)

    // Reject duplicate top-level core.dump in v6
    await writeFile(path.join(root, 'core.dump'), 'duplicate dump', { mode: 0o600 })
    assert.notEqual(run().status, 0)
    await rm(path.join(root, 'core.dump'))

    // Reject gzipped seal-files.tar.gz in v6
    await writeFile(path.join(root, 'seal-files.tar.gz'), 'gzipped archive', { mode: 0o600 })
    assert.notEqual(run().status, 0)
  } finally { await rm(tmp, { recursive: true, force: true }) }
})

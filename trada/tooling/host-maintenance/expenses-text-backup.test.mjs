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

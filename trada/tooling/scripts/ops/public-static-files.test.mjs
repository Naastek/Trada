import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, chmodSync, statSync, rmSync, realpathSync, symlinkSync, linkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { preparePublicStatic, verifyPublicStatic } from './public-static-files.mjs'
function fixture(t) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'public-static-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const source = path.join(root, 'dist'), stage = path.join(root, '.app.stage')
  mkdirSync(source, { mode: 0o700 }); mkdirSync(path.join(source, 'fonts'), { mode: 0o700 }); mkdirSync(stage)
  writeFileSync(path.join(source, 'index.html'), '<link href="fonts/face.css">', { mode: 0o600 })
  writeFileSync(path.join(source, 'fonts/face.css'), '@font-face{}', { mode: 0o600 })
  return { root, source, stage }
}
test('real rsync of private copied artifacts becomes publicly readable before swap with unchanged bytes', t => {
  const f = fixture(t)
  execFileSync('rsync', ['-a', f.source + '/', f.stage + '/'])
  assert.throws(() => verifyPublicStatic(f.stage), /unreadable/)
  const before = statSync(path.join(f.stage, 'index.html'))
  preparePublicStatic(f.stage)
  assert.equal(statSync(f.stage).mode & 0o777, 0o755)
  assert.equal(statSync(path.join(f.stage, 'fonts')).mode & 0o777, 0o755)
  const after = statSync(path.join(f.stage, 'index.html'))
  assert.equal(after.mode & 0o777, 0o644); assert.equal(after.ino, before.ino); assert.equal(after.uid, before.uid); assert.equal(after.mtimeMs, before.mtimeMs)
  assert.equal(readFileSync(path.join(f.stage, 'index.html'), 'utf8'), readFileSync(path.join(f.source, 'index.html'), 'utf8'))
  assert.equal(statSync(f.source).mode & 0o777, 0o700, 'source tree must remain untouched')
  chmodSync(path.join(f.stage, 'fonts'), 0o700); assert.throws(() => verifyPublicStatic(f.stage), /unreadable/)
})
for (const kind of ['symlink', 'hardlink', 'private', 'test-source']) test(`all-tree preflight rejects ${kind} before changing any permission`, t => {
  const f = fixture(t), filename = path.join(f.source, 'index.html')
  if (kind === 'symlink') symlinkSync(filename, path.join(f.source, 'z-link'))
  if (kind === 'hardlink') linkSync(filename, path.join(f.source, 'z-link'))
  if (kind === 'private') writeFileSync(path.join(f.source, '.env'), 'fixture-only')
  if (kind === 'test-source') writeFileSync(path.join(f.source, 'index.test.mjs'), 'fixture-only')
  assert.throws(() => preparePublicStatic(f.source)); assert.equal(statSync(f.source).mode & 0o777, 0o700); assert.equal(statSync(filename).mode & 0o777, 0o600)
})

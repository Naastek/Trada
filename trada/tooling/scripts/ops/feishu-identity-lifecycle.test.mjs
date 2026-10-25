import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync } from 'node:fs'
import { chmod, lstat, mkdtemp, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { acquireFeishuIdentityLifecycleLock } from './feishu-identity-lifecycle.mjs'

const cliPath = new URL('./feishu-identity-lifecycle.mjs', import.meta.url).pathname

function cliArgs(passauthSqlitePath) {
  return [cliPath, 'hold', '--passauth-sqlite', passauthSqlitePath]
}

async function startHolder(t, passauthSqlitePath) {
  const child = spawn(process.execPath, cliArgs(passauthSqlitePath), { stdio: ['pipe', 'pipe', 'pipe'] })
  t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL') })
  let stdout = ''
  let stderr = ''
  child.stdout.setEncoding('utf8')
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (chunk) => { stderr += chunk })
  const ready = new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`holder did not become ready: ${stderr}`)), 5_000)
    child.stdout.on('data', (chunk) => {
      stdout += chunk
      if (stdout.startsWith('ready\n')) {
        clearTimeout(timeout)
        resolve()
      }
    })
    child.once('exit', () => {
      clearTimeout(timeout)
      if (!stdout.startsWith('ready\n')) reject(new Error(`holder exited before ready: ${stderr}`))
    })
  })
  await ready
  return { child, stdout: () => stdout, stderr: () => stderr }
}

async function fixture(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-feishu-lifecycle-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  return { root, passauthSqlitePath: path.join(root, 'passauth.sqlite') }
}

test('bootstrap and erasure processes take the same exclusive lifecycle lock in sequence', async (t) => {
  const { passauthSqlitePath } = await fixture(t)
  const first = acquireFeishuIdentityLifecycleLock(passauthSqlitePath)
  const source = `
    import { acquireFeishuIdentityLifecycleLock } from ${JSON.stringify(new URL('./feishu-identity-lifecycle.mjs', import.meta.url).href)}
    try {
      acquireFeishuIdentityLifecycleLock(process.argv[1]).release()
    } catch (error) {
      console.error(error.message)
      process.exitCode = 7
    }
  `
  const blocked = spawnSync(process.execPath, ['--input-type=module', '-e', source, passauthSqlitePath], { encoding: 'utf8' })
  assert.equal(blocked.status, 7)
  assert.match(blocked.stderr, /lifecycle lock already exists/i)
  assert.equal(JSON.parse(await readFile(path.join(first.lockPath, 'owner.json'), 'utf8')).pid, process.pid)
  first.release()
  await assert.rejects(lstat(first.lockPath), /ENOENT/)

  const subsequent = spawnSync(process.execPath, ['--input-type=module', '-e', source, passauthSqlitePath], { encoding: 'utf8' })
  assert.equal(subsequent.status, 0, subsequent.stderr)
  await assert.rejects(lstat(first.lockPath), /ENOENT/)
})

test('stale directory, existing file, and symlink are never taken over or removed', async (t) => {
  const { root, passauthSqlitePath } = await fixture(t)
  const lockPath = path.join(root, '.feishu-identity-lifecycle.lock')
  mkdirSync(lockPath)
  await writeFile(path.join(lockPath, 'foreign'), 'preserve')
  assert.throws(() => acquireFeishuIdentityLifecycleLock(passauthSqlitePath), /lock already exists/i)
  assert.equal(await readFile(path.join(lockPath, 'foreign'), 'utf8'), 'preserve')
  await rm(lockPath, { recursive: true })

  await writeFile(lockPath, 'foreign-file')
  assert.throws(() => acquireFeishuIdentityLifecycleLock(passauthSqlitePath), /lock already exists/i)
  assert.equal(await readFile(lockPath, 'utf8'), 'foreign-file')
  await rm(lockPath)

  await symlink(path.join(root, 'missing'), lockPath)
  assert.throws(() => acquireFeishuIdentityLifecycleLock(passauthSqlitePath), /lock already exists/i)
  assert.ok((await lstat(lockPath)).isSymbolicLink())
})

test('group-writable lock parent is rejected before an entry is created', async (t) => {
  const { root, passauthSqlitePath } = await fixture(t)
  await chmod(root, 0o770)
  assert.throws(() => acquireFeishuIdentityLifecycleLock(passauthSqlitePath), /group\/world-writable/i)
  await assert.rejects(lstat(path.join(root, '.feishu-identity-lifecycle.lock')), /ENOENT/)
})

test('release refuses a foreign lock directory or owner record without deleting it', async (t) => {
  const { root, passauthSqlitePath } = await fixture(t)
  const first = acquireFeishuIdentityLifecycleLock(passauthSqlitePath)
  const moved = path.join(root, 'original-lock')
  await rename(first.lockPath, moved)
  mkdirSync(first.lockPath)
  await writeFile(path.join(first.lockPath, 'owner.json'), 'foreign-owner')
  assert.throws(() => first.release(), /foreign replacement/i)
  assert.equal(await readFile(path.join(first.lockPath, 'owner.json'), 'utf8'), 'foreign-owner')
  assert.ok((await lstat(path.join(moved, 'owner.json'))).isFile())

  mkdirSync(path.join(root, 'other'))
  const second = acquireFeishuIdentityLifecycleLock(path.join(root, 'other', 'passauth.sqlite'))
  const ownOwnerPath = path.join(second.lockPath, 'owner.json')
  await rename(ownOwnerPath, path.join(second.lockPath, 'moved-owner.json'))
  await writeFile(ownOwnerPath, 'foreign-owner')
  assert.throws(() => second.release(), /foreign replacement/i)
  assert.equal(await readFile(ownOwnerPath, 'utf8'), 'foreign-owner')
})

test('holder CLI emits ready, excludes contenders, and releases only after explicit command', async (t) => {
  const { root, passauthSqlitePath } = await fixture(t)
  const holder = await startHolder(t, passauthSqlitePath)
  assert.equal(holder.stdout(), 'ready\n')
  const contender = spawnSync(process.execPath, cliArgs(passauthSqlitePath), { input: 'release\n', encoding: 'utf8' })
  assert.equal(contender.status, 1)
  assert.equal(contender.stdout, '')
  assert.match(contender.stderr, /lifecycle lock already exists/i)
  assert.ok((await lstat(path.join(root, '.feishu-identity-lifecycle.lock'))).isDirectory())

  const exited = once(holder.child, 'exit')
  holder.child.stdin.end('release\n')
  const [code, signal] = await exited
  assert.equal(code, 0, holder.stderr())
  assert.equal(signal, null)
  assert.equal(holder.stdout(), 'ready\nreleased\n')
  await assert.rejects(lstat(path.join(root, '.feishu-identity-lifecycle.lock')), /ENOENT/)
})

test('holder CLI leaves a stale lock after unexpected EOF or SIGTERM', async (t) => {
  for (const ending of ['eof', 'sigterm']) {
    const { root, passauthSqlitePath } = await fixture(t)
    const holder = await startHolder(t, passauthSqlitePath)
    const exited = once(holder.child, 'exit')
    if (ending === 'eof') holder.child.stdin.end()
    else holder.child.kill('SIGTERM')
    const [code, signal] = await exited
    assert.notEqual(code, 0)
    assert.equal(signal, null)
    assert.equal(holder.stdout(), 'ready\n')
    assert.ok((await lstat(path.join(root, '.feishu-identity-lifecycle.lock', 'owner.json'))).isFile())
    const contender = spawnSync(process.execPath, cliArgs(passauthSqlitePath), { input: 'release\n', encoding: 'utf8' })
    assert.equal(contender.status, 1)
    assert.match(contender.stderr, /lifecycle lock already exists/i)
  }
})

test('holder CLI rejects any command other than exact release line and leaves the lock', async (t) => {
  const { root, passauthSqlitePath } = await fixture(t)
  const holder = await startHolder(t, passauthSqlitePath)
  const exited = once(holder.child, 'exit')
  holder.child.stdin.end('release\nextra')
  const [code] = await exited
  assert.equal(code, 1)
  assert.equal(holder.stdout(), 'ready\n')
  assert.match(holder.stderr(), /invalid release command/i)
  assert.ok((await lstat(path.join(root, '.feishu-identity-lifecycle.lock'))).isDirectory())
})

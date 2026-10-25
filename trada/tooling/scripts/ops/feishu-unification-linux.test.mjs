import assert from 'node:assert/strict'
import { createDecipheriv, createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { createServer } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { Readable, Writable } from 'node:stream'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, chmodSync, lstatSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { acquireFlock, assertLockEntity, createPrivateOperation, replacePrivateJson, snapshotConfig,
  writePrivateJsonExclusive } from './feishu-unification-linux-fs.mjs'
import { parseStrictEnvironment, readLiveFolioCredentials, runCommand, verifyNativeTenant } from './feishu-unification-linux-commands.mjs'
import { snapshotAndRestoreScope } from './feishu-unification-linux-backup.mjs'
import { assertSameFingerprint, fingerprintSqlite } from './feishu-unification-linux-backup-proof.mjs'
import { createPromotionOps, preflightLegacyTenantMetadata } from './feishu-unification-linux-promotion.mjs'
import { attestPassauthListener, proveChallenge } from './feishu-unification-linux-proof.mjs'
import { parseArgs, validateReview } from './feishu-unification-linux.mjs'
import { createLinuxFeishuAdapter, privateFailureReceipt, verifyMaintenance503,
  verifyPublicReadiness200 } from './feishu-unification-linux-adapter.mjs'
import { planFeishuUnification } from './feishu-unification-plan.mjs'
import './feishu-unification-linux-legacy.test.mjs'

function fixture(t) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'trada-unification-linux-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return root
}

function plan() {
  const sha = 'a'.repeat(40)
  const flags = Object.fromEntries(['passauth', 'seal', 'expenses'].map((app) => [app, { env: '0', runtime: '0', healthy: true }]))
  const snapshot = { activeCurrent: { sha, kind: 'full', complete: true },
    folioJournal: { sha, phase: 'active', healthy: true },
    identity: { storageState: 'disabled-uninitialized', lifecycleLockAbsent: true, flags }, pending: false }
  return planFeishuUnification({ expectedSha: sha, snapshot })
}

test('maintenance proof waits only until an observed 503 and uses a fixed deadline', async () => {
  let clock = 0
  const statuses = [200, 503]
  const budgets = []
  const result = await verifyMaintenance503({
    probe: async (remainingMs) => { budgets.push(remainingMs); return statuses.shift() },
    now: () => clock, wait: async (ms) => { clock += ms }, deadlineMs: 1000, intervalMs: 250,
  })
  assert.deepEqual(result, { status: 503 })
  assert.deepEqual(budgets, [1000, 750])
  assert.equal(clock, 250)
})

test('Linux adapter performs bounded curl probes until the local maintenance route returns 503', async () => {
  const calls = []
  const adapter = createLinuxFeishuAdapter({ review: { expectedSha: 'a'.repeat(40) },
    dependencies: { command: async (name, args, options) => {
      calls.push({ name, args, options })
      return calls.length === 1 ? '200' : '503'
    } } })
  assert.deepEqual(await adapter.verify503(), { status: 503 })
  assert.equal(calls.length, 2)
  for (const call of calls) {
    assert.equal(call.name, 'curl')
    assert.equal(call.args.at(-1), 'https://127.0.0.1/trada/')
    assert.ok(call.args.includes('--insecure'))
    assert.ok(call.args.includes('--noproxy'))
    assert.equal(Number(call.args[call.args.indexOf('--max-time') + 1]), call.options.timeoutMs / 1000)
    assert.ok(call.options.timeoutMs > 0 && call.options.timeoutMs <= 2500)
  }
})

test('maintenance proof rejects a permanent 200 at the deadline with only safe status metadata', async () => {
  let clock = 0
  let attempts = 0
  await assert.rejects(verifyMaintenance503({
    probe: async () => { attempts++; return 200 },
    now: () => clock, wait: async (ms) => { clock += ms }, deadlineMs: 1000, intervalMs: 250,
  }), (error) => {
    assert.equal(error.code, 'MAINTENANCE_HTTP_NOT_503')
    assert.equal(error.lastHttpStatus, 200)
    return true
  })
  assert.equal(attempts, 4)
  assert.equal(clock, 1000)
})

test('a late 503 cannot satisfy the maintenance proof deadline', async () => {
  let clock = 0
  await assert.rejects(verifyMaintenance503({
    probe: async () => { clock = 1001; return 503 },
    now: () => clock, wait: async () => {}, deadlineMs: 1000, intervalMs: 250,
  }), (error) => {
    assert.equal(error.code, 'MAINTENANCE_HTTP_DEADLINE_EXCEEDED')
    assert.equal(error.lastHttpStatus, 503)
    return true
  })
})

test('public readiness uses strict TLS, closes connections and accepts only timely 200', async () => {
  const calls = []
  const command = async (name, args, options) => {
    calls.push({ name, args, options })
    return calls.length === 1 ? '503' : '200'
  }
  assert.deepEqual(await verifyPublicReadiness200('https://111.231.23.215', command), { status: 200 })
  assert.equal(calls.length, 2)
  for (const call of calls) {
    assert.equal(call.name, 'curl')
    assert.equal(call.args.at(-1), 'https://111.231.23.215/trada/')
    assert.equal(call.args.includes('--insecure'), false)
    assert.ok(call.args.includes('--noproxy'))
    assert.ok(call.args.includes('Connection: close'))
    assert.equal(Number(call.args[call.args.indexOf('--max-time') + 1]), call.options.timeoutMs / 1000)
    assert.ok(call.options.timeoutMs <= 2500)
  }
  let clock = 0
  await assert.rejects(verifyPublicReadiness200('https://111.231.23.215', async () => '503', {
    probe: async () => 503, now: () => clock, wait: async (ms) => { clock += ms },
    deadlineMs: 1000, intervalMs: 250,
  }), (error) => {
    assert.equal(error.code, 'PUBLIC_HTTP_NOT_200')
    assert.equal(error.lastHttpStatus, 503)
    return true
  })
  assert.equal(clock, 1000)
  clock = 0
  await assert.rejects(verifyPublicReadiness200('https://111.231.23.215', async () => '200', {
    probe: async () => { clock = 1001; return 200 }, now: () => clock,
    wait: async () => {}, deadlineMs: 1000, intervalMs: 250,
  }), (error) => {
    assert.equal(error.code, 'PUBLIC_HTTP_DEADLINE_EXCEEDED')
    assert.equal(error.lastHttpStatus, 200)
    return true
  })
  clock = 0
  await assert.rejects(verifyPublicReadiness200('https://111.231.23.215', async () => '200', {
    probe: async () => { throw new Error('private TLS detail') }, now: () => clock,
    wait: async (ms) => { clock += ms }, deadlineMs: 500, intervalMs: 250,
  }), (error) => {
    assert.equal(error.code, 'PUBLIC_HTTP_PROBE_FAILED')
    assert.equal(error.lastHttpStatus, null)
    assert.equal(error.message.includes('private TLS detail'), false)
    return true
  })
})

test('failed maintenance receipt retains only a valid installation digest from pending evidence', () => {
  const hash = 'b'.repeat(64)
  const receipt = privateFailureReceipt({ evidence: { nginxOriginalSha256: 'a'.repeat(64) } },
    { phase: 'maintenance-active', gateConfirmedClosed: true },
    { nginxMaintenanceSha256: hash, rawResponse: 'private payload', credential: 'secret' }, 'time')
  assert.equal(receipt.evidence.nginxMaintenanceSha256, hash)
  assert.equal(receipt.evidence.nginxOriginalSha256, 'a'.repeat(64))
  assert.equal(receipt.status, 'needs-review')
  assert.equal(JSON.stringify(receipt).includes('private payload'), false)
  assert.equal(JSON.stringify(receipt).includes('secret'), false)
  const invalid = privateFailureReceipt({ evidence: {} }, {}, { nginxMaintenanceSha256: 'not-a-hash' }, 'time')
  assert.equal(Object.hasOwn(invalid.evidence, 'nginxMaintenanceSha256'), false)
})

test('maintenance proof records a stable probe failure code without raw response', async () => {
  let clock = 0
  let attempts = 0
  await assert.rejects(verifyMaintenance503({
    probe: async () => { attempts++; if (attempts === 1) return 502; throw new Error('private upstream payload') },
    now: () => clock, wait: async (ms) => { clock += ms }, deadlineMs: 600, intervalMs: 200,
  }), (error) => {
    assert.equal(error.code, 'MAINTENANCE_HTTP_PROBE_FAILED')
    assert.equal(error.lastHttpStatus, 502)
    assert.equal(error.message.includes('private upstream payload'), false)
    return true
  })
  assert.equal(clock, 600)
})

test('protected review CLI requires exact, explicit activation and secret-free descriptor', () => {
  const sha = 'a'.repeat(40)
  assert.deepEqual(parseArgs(['--confirm-production-head', sha, '--plan', '/root/plan.json']),
    { expectedSha: sha, planFile: '/root/plan.json', confirm: false })
  assert.equal(parseArgs(['--confirm-production-head', sha, '--plan', '/root/plan.json', '--confirm-feishu-unification']).confirm, true)
  assert.throws(() => parseArgs(['--confirm-production-head', sha, '--plan', '/root/plan.json', '--confirm-feishu-unification', '--confirm-feishu-unification']))
  const value = { schemaVersion: 1, expectedSha: sha, descriptor: plan(), operationId: 'activation-1',
    nginxSite: '/etc/nginx/sites-available/formdesk', publicOrigin: 'https://111.231.23.215',
    orgAlias: 'tenant-main', tenant: { appId: 'cli_12345678', tenantKey: 'tenant_1', tenantName: '示例组织' },
    seal: { connectionId: 'main' }, expenses: { connectionId: 'primary', canonicalProbeInstanceCode: 'probe-1', canonicalProbeUserId: 'user-1' } }
  assert.equal(validateReview(value, sha), value)
  assert.equal(validateReview({ ...value, descriptor: null }, sha, { allowDraft: true }).descriptor, null)
  assert.throws(() => validateReview({ ...value, descriptor: null }, sha))
  assert.throws(() => validateReview({ ...value, secret: 'must never be stored here' }, sha))
  assert.throws(() => validateReview({ ...value, nginxSite: '/tmp/site' }, sha))
})

test('live Folio credentials come only from stable MainPID process environment', async () => {
  const calls = []
  const command = async (_name, args) => { calls.push(args); return '1234\n' }
  const raw = Buffer.from('FOLIO_FEISHU_APP_ID=cli_12345678\0FOLIO_FEISHU_APP_SECRET=private\0FOLIO_FEISHU_EVENT_VERIFICATION_TOKEN=verify\0FOLIO_FEISHU_EVENT_ENCRYPT_KEY=encrypt\0')
  const credentials = await readLiveFolioCredentials({ command, readFile: (filename) => {
    assert.equal(filename, '/proc/1234/environ'); return raw
  } })
  assert.equal(credentials.appId, 'cli_12345678')
  assert.equal(calls.length, 2)
  assert.throws(() => parseStrictEnvironment('A=one\0A=two\0', ['A']), /duplicate/)
  let index = 0
  await assert.rejects(readLiveFolioCredentials({ command: async () => index++ ? '1235\n' : '1234\n', readFile: () => raw }))
})

test('native tenant proof makes exactly one token POST and one tenant GET, and rejects mismatch', async () => {
  const calls = []
  const fetcher = async (url, options) => {
    calls.push({ url, method: options.method, body: options.body })
    return { ok: true, text: async () => JSON.stringify(url.endsWith('/internal')
      ? { code: 0, tenant_access_token: 'token' }
      : { code: 0, data: { tenant: { tenant_key: 'tenant_1', name: '示例组织' } } }) }
  }
  const credentials = { appId: 'cli_12345678', appSecret: 'secret' }
  const expected = { appId: credentials.appId, tenantKey: 'tenant_1', tenantName: '示例组织' }
  const proof = await verifyNativeTenant(credentials, expected, { fetcher })
  assert.equal(proof.method, 'native-tenant-query')
  assert.deepEqual(calls.map((call) => call.method), ['POST', 'GET'])
  assert.ok(calls[0].url.includes('/auth/v3/tenant_access_token/internal'))
  assert.ok(calls[1].url.includes('/tenant/v2/tenant/query'))
  await assert.rejects(verifyNativeTenant(credentials, { ...expected, tenantName: '另一个组织' }, { fetcher }), /differs/)
})

test('private operation journal is exclusive and config snapshot retains exact bytes', (t) => {
  const root = fixture(t)
  const paths = { pendingRoot: path.join(root, 'pending') }
  const own = createPrivateOperation(paths, 'activation-1', { uid: process.getuid() })
  assert.equal(lstatSync(own.directory).mode & 0o777, 0o700)
  writePrivateJsonExclusive(own.pending, { phase: 'pending' })
  assert.equal(lstatSync(own.pending).mode & 0o777, 0o600)
  assert.throws(() => writePrivateJsonExclusive(own.pending, {}), /EEXIST/)
  // replacePrivateJson deliberately rejects world-writable ancestors such as /tmp.
  const source = path.join(root, 'source.env')
  const backup = path.join(own.directory, 'source.env')
  writeFileSync(source, 'TOKEN=synthetic-secret\n', { mode: 0o600 })
  const receipt = snapshotConfig(source, backup)
  assert.equal(receipt.sha256.length, 64)
  assert.equal(readFileSync(backup, 'utf8'), readFileSync(source, 'utf8'))
})

test('flock holder uses inherited no-follow fd and releases only its own child', async (t) => {
  const root = fixture(t)
  const lock = path.join(root, 'one.lock')
  writeFileSync(lock, '', { mode: 0o600 })
  let child
  const spawnProcess = (command, args, options) => {
    assert.equal(command, '/bin/sh')
    assert.equal(args[0], '-c')
    assert.ok(args[1].startsWith('/usr/bin/flock -n 3'))
    assert.equal(typeof options.stdio[3], 'number')
    child = new EventEmitter()
    child.exitCode = null
    child.stdout = new Readable({ read() {} })
    child.stderr = new Readable({ read() {} })
    child.stdin = new Writable({ write(_chunk, _encoding, callback) { callback() } })
    child.stdin.on('finish', () => { child.exitCode = 0; child.emit('exit', 0); child.emit('close', 0) })
    child.kill = () => { child.exitCode = 1; child.emit('exit', 1) }
    queueMicrotask(() => child.stdout.push('ready\n'))
    return child
  }
  const holder = await acquireFlock(lock, { spawnProcess, ownerUid: process.getuid() })
  assert.equal(holder.owned, true)
  await holder.release()
  assert.equal(child.exitCode, 0)
})

test('mixed owner lock policy pins existing root and ubuntu files to their own inode', async (t) => {
  const root = fixture(t)
  const absent = path.join(root, 'deploy.lock')
  await assert.rejects(acquireFlock(absent, { ownerUid: process.getuid() }), /ENOENT/)
  const stat = (uid, gid, mode, ino) => ({ uid, gid, mode, ino, dev: 1, nlink: 1,
    isFile: () => true, isSymbolicLink: () => false })
  assert.doesNotThrow(() => assertLockEntity(stat(0, 0, 0o100600, 11), stat(0, 0, 0o100600, 11),
    { ownerUid: 0, fileMode: 0o600 }))
  assert.doesNotThrow(() => assertLockEntity(stat(1000, 1001, 0o100664, 12), stat(1000, 1001, 0o100664, 12),
    { ownerUid: 1000, ownerGid: 1001, fileMode: 0o664 }))
  assert.throws(() => assertLockEntity(stat(1000, 1001, 0o100664, 12), stat(1000, 1001, 0o100664, 12),
    { ownerUid: 0, fileMode: 0o600 }), /unsafe flock/)
  assert.throws(() => assertLockEntity(stat(1000, 1001, 0o100664, 12), stat(1000, 1001, 0o100664, 13),
    { ownerUid: 1000, ownerGid: 1001, fileMode: 0o664 }), /replaced inode/)
})

test('three SQLite databases use online backup and isolated quick-check without identity sidecar', async (t) => {
  const root = fixture(t)
  const dbRoot = path.join(root, 'db')
  const envRoot = path.join(root, 'env')
  mkdirSync(dbRoot, { mode: 0o700 }); mkdirSync(envRoot, { mode: 0o700 })
  const paths = { backups: path.join(root, 'backups'), db: {}, env: {} }
  paths.db.identity = path.join(dbRoot, 'feishu-identity.sqlite')
  const schemas = {
    passauth: `create table shared_accounts(id text primary key,status text,is_platform_admin integer,must_change_password integer);
      create table shared_sessions(id text primary key,account_id text,revoked_at text);`,
    seal: `create table seal_cases(id text primary key,operator_auth_user_id text,status text);
      create table seal_case_grants(case_id text,grantee_auth_user_id text,can_read integer,can_write integer);
      create table seal_feishu_instance_owners(tenant_key text,approval_code text,instance_code text,connection_id text,owner_app_id text);`,
    expenses: `create table custom_rule_categories(id text primary key);
      create table expenses_feishu_submissions(id text primary key,owner_auth_user_id text,status text,instance_code text);
      create table expenses_feishu_revisions(id text primary key,source_submission_id text,owner_auth_user_id text,status text,instance_code text);
      create table expenses_feishu_legacy_reader_contexts(submission_id text primary key,connection_id text,owner_auth_user_id text,instance_code text);`,
  }
  for (const [app, schema] of Object.entries(schemas)) {
    paths.db[app] = path.join(dbRoot, `${app}.sqlite`)
    paths.env[app] = path.join(envRoot, `${app}.env`)
    const db = new DatabaseSync(paths.db[app]); db.exec(schema); db.close()
    writeFileSync(paths.env[app], 'TRADA_FEISHU_IDENTITY_ENABLED=0\n', { mode: 0o600 })
  }
  const proof = await snapshotAndRestoreScope({ phase: 'baseline', operationId: 'activation-1',
    state: 'disabled-uninitialized', paths, ownerUid: process.getuid() })
  assert.equal(proof.databaseCount, 3)
  assert.equal(proof.isolatedRestore, true)
  assert.equal(proof.identityArtifactPresent, false)
  assert.ok(readFileSync(path.join(paths.backups, 'activation-1', 'baseline', 'receipt.json'), 'utf8').includes('passauth'))
  await assert.rejects(snapshotAndRestoreScope({ phase: 'baseline', operationId: 'activation-1',
    state: 'disabled-uninitialized', paths, ownerUid: process.getuid() }))
})

test('full logical restore fingerprint catches equal-count owner or status changes', (t) => {
  const root = fixture(t)
  const source = path.join(root, 'source.sqlite')
  const restored = path.join(root, 'restored.sqlite')
  const schema = `create table seal_cases(id text primary key,operator_auth_user_id text,status text);
    create table seal_case_grants(case_id text,grantee_auth_user_id text,can_read integer,can_write integer);
    create table seal_feishu_instance_owners(tenant_key text,approval_code text,instance_code text,connection_id text,owner_app_id text);`
  for (const filename of [source, restored]) {
    const db = new DatabaseSync(filename)
    db.exec(schema)
    db.prepare('insert into seal_cases values(?,?,?)').run('case-1', 'owner-1', 'pending')
    db.close()
  }
  const before = fingerprintSqlite(source, 'seal')
  const copy = fingerprintSqlite(restored, 'seal')
  assertSameFingerprint(before, copy, copy, 'same rows')
  const db = new DatabaseSync(restored)
  db.prepare('update seal_cases set status=? where id=?').run('approved', 'case-1')
  db.close()
  const changed = fingerprintSqlite(restored, 'seal')
  assert.equal(before.totalRows, changed.totalRows)
  assert.throws(() => assertSameFingerprint(before, changed, changed, 'changed case'), /logicalSha256/)
})

test('promotion plan refuses in-flight Expenses and performs no business write before native tenant proof', async (t) => {
  const root = fixture(t)
  const passauthEnv = path.join(root, 'passauth.env')
  writeFileSync(passauthEnv, `TRADA_INTERNAL_TOKEN=${'x'.repeat(40)}\n`, { mode: 0o600 })
  const review = { tenant: { appId: 'cli_12345678', tenantKey: 'tenant_1', tenantName: '示例组织' },
    seal: { connectionId: 'main' }, expenses: { connectionId: 'primary' } }
  const sealFile = path.join(root, 'seal.sqlite')
  const expensesFile = path.join(root, 'expenses.sqlite')
  const sealDb = new DatabaseSync(sealFile)
  sealDb.exec(`create table seal_feishu_connections(id text primary key,app_id text,app_secret_ciphertext text,verification_token_ciphertext text,tenant_key text,approval_code text);
    create table seal_feishu_events(connection_id text,status text);
    create table seal_feishu_verified_event_inbox(connection_id text,status text);
    create table seal_feishu_instance_owners(connection_id text,tenant_key text,approval_code text,instance_code text,owner_app_id text);
    create table seal_cases(id text primary key,status text);`)
  sealDb.prepare('insert into seal_feishu_connections values(?,?,?,?,?,?)').run('main','cli_legacy','cipher-secret','cipher-token','','approval-1')
  sealDb.close()
  const expensesDb = new DatabaseSync(expensesFile)
  expensesDb.exec(`create table expenses_feishu_connections(id text primary key,app_id text,encrypted_app_secret text,tenant_key text,revision integer,approval_code text);
    create table expenses_feishu_submissions(id text primary key,connection_id text,status text,owner_auth_user_id text,instance_code text);
    create table expenses_feishu_revisions(id text primary key,connection_id text,status text);
    create table expenses_feishu_legacy_reader_contexts(submission_id text primary key,connection_id text,owner_auth_user_id text,instance_code text);`)
  expensesDb.prepare('insert into expenses_feishu_connections values(?,?,?,?,?,?)').run('primary','cli_legacy','cipher-secret','',1,'approval-1')
  expensesDb.close()
  const paths = { env: { passauth: passauthEnv }, db: { seal: sealFile, expenses: expensesFile } }
  const calls = []
  let blocked = true
  let legacyTenantKey = ''
  let sealLegacyTenantKey = ''
  const dependencies = {
    readLiveFolioCredentials: async () => ({ appId: 'cli_12345678', appSecret: 'hidden' }),
    verifyNativeTenant: async () => ({ method: 'native-tenant-query', appId: 'cli_12345678', tenantKey: 'tenant_1', tenantName: '示例组织', verifiedAt: new Date().toISOString() }),
    internalJson: async (_origin, endpoint, _token, options) => {
      calls.push({ endpoint, method: options?.method ?? 'GET' })
      if (endpoint.endsWith('/main')) return { connectionId: 'main', legacyAppId: 'cli_legacy',
        configuredTenantKey: sealLegacyTenantKey, approvalCode: 'approval-1', knownBatches: 1, knownEvents: 0,
        knownCases: 1, alreadyVersioned: false }
      return { connectionId: 'primary', workflowHash: 'a'.repeat(64),
        current: { appId: 'cli_legacy', tenantKey: legacyTenantKey, approvalCode: 'approval-1', revision: 1, enabled: true, canonical: false },
        blocked, pendingSubmissionCount: blocked ? 1 : 0, pendingRevisionCount: 0 }
    },
  }
  const ops = createPromotionOps({ review, paths, dependencies })
  await assert.rejects(ops.readPromotionPlans(), /conflict or in-flight/)
  assert.ok(calls.every((call) => call.method === 'GET'))
  blocked = false
  assert.deepEqual(await ops.readPromotionPlans(),
    { seal: true, expenses: true, nativeProof: true, conflicts: 0, inFlight: 0 })
  assert.deepEqual(preflightLegacyTenantMetadata(review, paths), { legacyTenantsCompatible: true })
  legacyTenantKey = 'other-tenant'
  await assert.rejects(ops.readPromotionPlans(), /conflict or in-flight/)
  const changed = new DatabaseSync(expensesFile)
  changed.prepare('update expenses_feishu_connections set tenant_key=? where id=?').run('other-tenant','primary')
  changed.close()
  assert.throws(() => preflightLegacyTenantMetadata(review, paths), /conflicts/)
  legacyTenantKey = undefined
  await assert.rejects(ops.readPromotionPlans(), /conflict or in-flight/)
  legacyTenantKey = ''
  sealLegacyTenantKey = undefined
  await assert.rejects(ops.readPromotionPlans(), /Seal promotion plan has a conflict/)
})

test('timed-out command kills its owned process group including child writes', async (t) => {
  const root = fixture(t)
  const marker = path.join(root, 'late-write')
  const childSource = `setTimeout(()=>require('node:fs').writeFileSync(${JSON.stringify(marker)},'late'),1000)`
  const parentSource = `require('node:child_process').spawn(process.execPath,['-e',${JSON.stringify(childSource)}],{stdio:'ignore'});setInterval(()=>{},1000)`
  await assert.rejects(runCommand(process.execPath, ['-e', parentSource], { timeoutMs: 100 }), /timed out|process group/)
  await new Promise((resolve) => setTimeout(resolve, 1200))
  assert.throws(() => readFileSync(marker), /ENOENT/)
})

test('real HTTP signed encrypted challenge fails for wrong, absent, and stale routes', async (t) => {
  const credentials = { appId: 'cli_12345678', verificationToken: 'synthetic-verification-token',
    encryptKey: 'synthetic-encryption-key-32-bytes' }
  const server = createServer(async (request, response) => {
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    if (request.url !== '/api/passauth/integrations/feishu/events/main') { response.writeHead(404).end(); return }
    const raw = Buffer.concat(chunks)
    const timestamp = request.headers['x-lark-request-timestamp']
    const nonce = request.headers['x-lark-request-nonce']
    const signature = createHash('sha256').update(timestamp).update(nonce).update(credentials.encryptKey).update(raw).digest('hex')
    if (signature !== request.headers['x-lark-signature']) { response.writeHead(401).end(); return }
    const bytes = Buffer.from(JSON.parse(raw.toString('utf8')).encrypt, 'base64')
    const decipher = createDecipheriv('aes-256-cbc', createHash('sha256').update(credentials.encryptKey).digest(), bytes.subarray(0, 16))
    const payload = JSON.parse(Buffer.concat([decipher.update(bytes.subarray(16)), decipher.final()]).toString('utf8'))
    if (payload.type !== 'url_verification' || payload.token !== credentials.verificationToken ||
        payload.app_id !== credentials.appId || payload.tenant_key !== 'tenant_1') { response.writeHead(401).end(); return }
    response.setHeader('content-type', 'application/json')
    response.end(JSON.stringify({ challenge: payload.challenge }))
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise((resolve) => server.close(resolve)))
  const origin = `http://127.0.0.1:${server.address().port}`
  assert.deepEqual(await proveChallenge(`${origin}/api/passauth/integrations/feishu/events/main`, credentials, 'tenant_1'), { reflected: true })
  await assert.rejects(proveChallenge(`${origin}/api/passauth/integrations/feishu/events/wrong`, credentials, 'tenant_1'), /HTTP 404/)
  await assert.rejects(proveChallenge(`${origin}/unmounted`, credentials, 'tenant_1'), /HTTP 404/)
  const staleFetcher = async () => ({ status: 200, text: async () => '{"challenge":"old"}' })
  await assert.rejects(proveChallenge(`${origin}/api/passauth/integrations/feishu/events/main`, credentials, 'tenant_1',
    { fetcher: staleFetcher }), /differs/)
})

test('PassAuth listener attestation rejects old process even when systemctl claims active', async (t) => {
  const root = fixture(t)
  const packageRoot = path.join(root, 'backend/apps/platform')
  const entry = path.join(packageRoot, 'dist-server/server/index.js')
  mkdirSync(path.dirname(entry), { recursive: true, mode: 0o700 })
  writeFileSync(entry, 'server entry\n')
  const env = Buffer.from('TRADA_FEISHU_IDENTITY_ENABLED=1\0FEISHU_IDENTITY_SQLITE_PATH=/identity.sqlite\0TRADA_FEISHU_INGRESS_CONFIG_PATH=/ingress.json\0')
  const stat = (pid, ppid) => Buffer.from(`${pid} (node) S ${ppid} 0 0 0`)
  const readFile = (filename) => {
    if (filename.endsWith('/environ')) return env
    if (filename.endsWith('/cmdline')) return Buffer.from('node\0dist-server/server/index.js\0')
    if (filename === '/proc/102/stat') return stat(102, 101)
    if (filename === '/proc/101/stat') return stat(101, 100)
    if (filename === '/proc/202/stat') return stat(202, 300)
    if (filename === '/proc/300/stat') return stat(300, 1)
    throw new Error(`unexpected synthetic proc file ${filename}`)
  }
  let listener = 102
  const command = async (_name, args) => {
    if (args.includes('MainPID')) return '100\n'
    if (args.includes('WorkingDirectory')) return `${root}\n`
    if (args.includes('ExecStart')) return '{ path=/usr/bin/npm ; argv[]=/usr/bin/npm --workspace ./backend/apps/platform run start ; }\n'
    if (args[0] === '-H') return `LISTEN 0 511 127.0.0.1:5176 0.0.0.0:* users:(("node",pid=${listener},fd=12))\n`
    throw new Error(`unexpected synthetic command ${args.join(' ')}`)
  }
  const realpath = (filename) => filename === '/proc/100/cwd' ? root : packageRoot
  const options = { releaseRoot: root, ingressConfigPath: '/ingress.json', identityPath: '/identity.sqlite',
    command, readFile, realpath }
  assert.equal((await attestPassauthListener(options)).listenerPid, 102)
  listener = 202
  await assert.rejects(attestPassauthListener(options), /not a child/)
})

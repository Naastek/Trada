import { DatabaseSync } from 'node:sqlite'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { hashPassword } from '../../server/auth/password'
import { createRepository, type PlatformRepository } from '../../server/db/repository'

async function reserveLoopbackPort(): Promise<number> {
  const server = createServer()
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') {
    server.close()
    throw new Error('Failed to reserve a loopback port')
  }
  const port = address.port
  server.close()
  await once(server, 'close')
  return port
}

describe('PassAuth initial-admin bootstrap', () => {
  let runtimeDir = ''
  let sqlitePath = ''
  const openRepositories = new Set<PlatformRepository>()

  function openRepository() {
    const repository = createRepository({ sqlitePath })
    openRepositories.add(repository)
    return repository
  }

  function closeRepository(repository: PlatformRepository) {
    repository.close()
    openRepositories.delete(repository)
  }

  beforeEach(async () => {
    runtimeDir = await mkdtemp(join(tmpdir(), 'platform-initial-admin-'))
    sqlitePath = join(runtimeDir, 'platform.sqlite')
  })

  afterEach(async () => {
    for (const repository of openRepositories) {
      repository.close()
    }
    openRepositories.clear()
    await rm(runtimeDir, { recursive: true, force: true })
  })

  it('starts with the username retained and a blank password without creating an account or marker', async () => {
    const port = await reserveLoopbackPort()
    const serverProcess = spawn(
      process.execPath,
      ['--import', 'tsx', join(import.meta.dirname, '../../server/index.ts')],
      {
        cwd: join(import.meta.dirname, '../..'),
        env: {
          ...process.env,
          HOST: '127.0.0.1',
          NODE_ENV: 'production',
          PLATFORM_INITIAL_ADMIN_PASSWORD: '',
          PLATFORM_INITIAL_ADMIN_USERNAME: 'admin',
          PLATFORM_SESSION_COOKIE_SECURE: 'true',
          PLATFORM_SESSION_SECRET: 'platform-bootstrap-session-secret-32-bytes-minimum',
          PLATFORM_SQLITE_PATH: sqlitePath,
          PLATFORM_TRUST_PROXY: '1',
          PORT: String(port),
          TRADA_INTERNAL_TOKEN: 'platform-bootstrap-internal-token-32-bytes-minimum',
        },
      },
    )
    let stdout = ''
    let stderr = ''

    try {
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => {
          cleanup()
          reject(new Error(`PassAuth startup timed out. stderr: ${stderr}`))
        }, 5_000)
        const onStdout = (chunk: Buffer) => {
          stdout += chunk.toString()
          if (stdout.includes('PassAuth server listening')) {
            cleanup()
            resolve()
          }
        }
        const onStderr = (chunk: Buffer) => {
          stderr += chunk.toString()
        }
        const onExit = (code: number | null) => {
          cleanup()
          reject(new Error(`PassAuth exited before listening with code ${code}. stderr: ${stderr}`))
        }
        const onError = (error: Error) => {
          cleanup()
          reject(error)
        }
        const cleanup = () => {
          clearTimeout(timeout)
          serverProcess.stdout.off('data', onStdout)
          serverProcess.stderr.off('data', onStderr)
          serverProcess.off('exit', onExit)
          serverProcess.off('error', onError)
        }

        serverProcess.stdout.on('data', onStdout)
        serverProcess.stderr.on('data', onStderr)
        serverProcess.once('exit', onExit)
        serverProcess.once('error', onError)
      })
    } finally {
      if (serverProcess.exitCode === null && serverProcess.signalCode === null) {
        const exited = once(serverProcess, 'exit')
        serverProcess.kill('SIGTERM')
        await exited
      }
    }

    const verificationDatabase = new DatabaseSync(sqlitePath)
    try {
      const accountCount = verificationDatabase.prepare('select count(*) as count from shared_accounts').get() as {
        count: number
      }
      const markerCount = verificationDatabase.prepare('select count(*) as count from platform_bootstrap_markers').get() as {
        count: number
      }
      expect(accountCount.count).toBe(0)
      expect(markerCount.count).toBe(0)
    } finally {
      verificationDatabase.close()
    }
  })

  it('creates the initial admin once and never recreates it after deletion and restart', async () => {
    const firstRepository = openRepository()

    const firstResult = firstRepository.bootstrapInitialAdmin({
      username: 'bootstrap-admin',
      passwordHash: hashPassword('first-bootstrap-password'),
    })

    expect(firstResult.outcome).toBe('created')
    expect(firstRepository.getAccountByUsername('bootstrap-admin')).toMatchObject({
      status: 'active',
      isPlatformAdmin: true,
    })
    expect(await firstRepository.authenticateAccount('bootstrap-admin', 'first-bootstrap-password')).not.toBeNull()
    expect(firstRepository.listAuditLogs()).toContainEqual(expect.objectContaining({
      actorAccountId: firstResult.account?.id,
      targetAccountId: firstResult.account?.id,
      action: 'bootstrap_initial_platform_admin',
    }))
    closeRepository(firstRepository)

    const cleanupDatabase = new DatabaseSync(sqlitePath)
    cleanupDatabase.prepare("delete from shared_accounts where username = 'bootstrap-admin'").run()
    cleanupDatabase.close()

    const restartedRepository = openRepository()
    const restartResult = restartedRepository.bootstrapInitialAdmin({
      username: 'bootstrap-admin',
      passwordHash: hashPassword('old-secret-still-in-environment'),
    })

    expect(restartResult.outcome).toBe('already_completed')
    expect(restartedRepository.getAccountByUsername('bootstrap-admin')).toBeNull()
    expect(restartedRepository.listAccounts()).toEqual([])
  })

  it('marks bootstrap complete without inserting an admin when the database already has accounts', async () => {
    const firstRepository = openRepository()
    firstRepository.createAccount({
      username: 'existing-owner',
      passwordHash: hashPassword('existing-owner-password'),
      status: 'active',
      isPlatformAdmin: false,
    })

    const firstResult = firstRepository.bootstrapInitialAdmin({
      username: 'unexpected-bootstrap-admin',
      passwordHash: hashPassword('bootstrap-secret'),
    })

    expect(firstResult).toEqual({ outcome: 'skipped_nonempty', account: null })
    expect(firstRepository.getAccountByUsername('unexpected-bootstrap-admin')).toBeNull()
    expect(await firstRepository.authenticateAccount('existing-owner', 'existing-owner-password')).not.toBeNull()
    closeRepository(firstRepository)

    const cleanupDatabase = new DatabaseSync(sqlitePath)
    cleanupDatabase.prepare('delete from shared_accounts').run()
    cleanupDatabase.close()

    const restartedRepository = openRepository()
    const restartResult = restartedRepository.bootstrapInitialAdmin({
      username: 'unexpected-bootstrap-admin',
      passwordHash: hashPassword('bootstrap-secret'),
    })

    expect(restartResult).toEqual({ outcome: 'already_completed', account: null })
    expect(restartedRepository.listAccounts()).toEqual([])
  })

  it('serializes competing startup processes without duplicate creation or startup failure', async () => {
    const schemaRepository = openRepository()
    closeRepository(schemaRepository)
    const setupDatabase = new DatabaseSync(sqlitePath)
    setupDatabase.exec(`
      create trigger slow_initial_admin_insert
      before insert on shared_accounts
      when new.is_platform_admin = 1
      begin
        select sum(value) from (
          with recursive delay(value) as (
            values(0)
            union all
            select value + 1 from delay where value < 200000
          )
          select value from delay
        );
      end;
    `)
    setupDatabase.close()

    const repositoryUrl = pathToFileURL(join(import.meta.dirname, '../../server/db/repository.ts')).href
    const workerScript = `
      import { createRepository } from ${JSON.stringify(repositoryUrl)};
      const repository = createRepository({ sqlitePath: ${JSON.stringify(sqlitePath)} });
      try {
        process.stdout.write('ready\\n');
        await new Promise((resolve) => process.stdin.once('data', resolve));
        const result = repository.bootstrapInitialAdmin({
          username: 'concurrent-admin',
          passwordHash: 'concurrent-password-hash',
        });
        process.stdout.write(result.outcome + '\\n');
      } finally {
        repository.close();
      }
    `

    const startWorker = () => {
      const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '--eval', workerScript], {
        stdio: ['pipe', 'pipe', 'pipe'],
      })
      let stdout = ''
      let stderr = ''
      const ready = new Promise<void>((resolve) => {
        child.stdout.on('data', (chunk: Buffer) => {
          stdout += chunk.toString()
          if (stdout.includes('ready\n')) resolve()
        })
      })
      child.stderr.on('data', (chunk: Buffer) => {
        stderr += chunk.toString()
      })
      const finished = new Promise<string>((resolve, reject) => {
        child.once('error', reject)
        child.once('exit', (code) => {
          if (code !== 0) {
            reject(new Error(`bootstrap worker exited ${code}: ${stderr}`))
            return
          }
          resolve(stdout.trim().split('\n').at(-1) ?? '')
        })
      })
      return { child, ready, finished }
    }
    const workers = [startWorker(), startWorker()]
    await Promise.all(workers.map((worker) => worker.ready))
    workers.forEach((worker) => worker.child.stdin.end('go\n'))

    expect((await Promise.all(workers.map((worker) => worker.finished))).sort()).toEqual([
      'already_completed',
      'created',
    ])
    const verificationRepository = openRepository()
    expect(verificationRepository.listAccounts().map((account) => account.username)).toEqual(['concurrent-admin'])
    expect(verificationRepository.listAuditLogs().filter((log) => log.action === 'bootstrap_initial_platform_admin')).toHaveLength(1)
  })

  it('rolls back account creation when completing the marker fails', () => {
    const repository = openRepository()
    const faultDatabase = new DatabaseSync(sqlitePath)
    faultDatabase.exec(`
      create trigger fail_initial_admin_marker
      before insert on platform_bootstrap_markers
      begin
        select raise(abort, 'forced marker failure');
      end;
    `)
    faultDatabase.close()

    expect(() => repository.bootstrapInitialAdmin({
      username: 'rollback-admin',
      passwordHash: 'rollback-password-hash',
    })).toThrow(/forced marker failure/)
    expect(repository.listAccounts()).toEqual([])

    const recoveryDatabase = new DatabaseSync(sqlitePath)
    recoveryDatabase.exec('drop trigger fail_initial_admin_marker')
    recoveryDatabase.close()

    expect(repository.bootstrapInitialAdmin({
      username: 'rollback-admin',
      passwordHash: 'rollback-password-hash',
    }).outcome).toBe('created')
    expect(repository.listAccounts().map((account) => account.username)).toEqual(['rollback-admin'])
  })

  it('rolls back the initial account and marker when the bootstrap audit fails', () => {
    const repository = openRepository()
    const faultDatabase = new DatabaseSync(sqlitePath)
    faultDatabase.exec(`
      create trigger fail_initial_admin_audit
      before insert on platform_audit_logs
      when new.action = 'bootstrap_initial_platform_admin'
      begin
        select raise(abort, 'credential=secret forced bootstrap audit failure');
      end;
    `)
    faultDatabase.close()

    expect(() => repository.bootstrapInitialAdmin({
      username: 'audit-rollback-admin',
      passwordHash: 'audit-rollback-password-hash',
    })).toThrow(/forced bootstrap audit failure/)
    expect(repository.listAccounts()).toEqual([])

    const verificationDatabase = new DatabaseSync(sqlitePath)
    expect((verificationDatabase.prepare('select count(*) as count from platform_bootstrap_markers').get() as { count: number }).count).toBe(0)
    verificationDatabase.close()
  })
})

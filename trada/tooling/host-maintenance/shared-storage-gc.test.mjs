import { test } from 'node:test'
import { existsSync } from 'node:fs'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile, mkdir, rm, utimes } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

async function run({ busyNpm = false } = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'storage-gc-'))
  try {
    const bin = path.join(root, 'bin')
    const home = path.join(root, 'home', 'ubuntu')
    const varLog = path.join(root, 'var', 'log')
    const varCrash = path.join(root, 'var', 'crash')
    const tdsDir = path.join(home, '.tds')
    const npmCacache = path.join(home, '.npm', '_cacache')
    const helperLog = path.join(root, 'helper-calls')
    const helperScript = path.join(root, 'prune-trada-rollbacks.py')

    await mkdir(bin, { recursive: true })
    await mkdir(npmCacache, { recursive: true })
    await mkdir(tdsDir, { recursive: true })
    await mkdir(varLog, { recursive: true })
    await mkdir(varCrash, { recursive: true })

    const oldTime = new Date(Date.now() - 10 * 86400 * 1000)
    const oldNpmFile = path.join(npmCacache, 'old-entry')
    const tdsFile = path.join(tdsDir, 'keep-me')
    const activeApport = path.join(varLog, 'apport.log')
    const oldApport = path.join(varLog, 'apport.log.1')
    const oldCrash = path.join(varCrash, 'app.crash')

    await writeFile(oldNpmFile, 'old-npm')
    await writeFile(tdsFile, 'runtime-state')
    await writeFile(activeApport, 'active')
    await writeFile(oldApport, 'old-rotated-apport')
    await writeFile(oldCrash, 'old-crash')
    for (const f of [oldNpmFile, tdsFile, oldApport, oldCrash]) {
      await utimes(f, oldTime, oldTime)
    }

    await writeFile(helperScript, `import sys\nopen(${JSON.stringify(helperLog)}, 'a').write(' '.join(sys.argv[1:]) + '\\n')\nprint('storage-gc|trada-rollbacks|complete|kept=1|protected=0|deleted=0|keep_limit=10')\n`)

    const script = (await readFile(new URL('./shared-storage-gc', import.meta.url), 'utf8'))
      .replace('PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin', `PATH="${bin}:$PATH"`)
      .replaceAll('/etc/shared-project-backup-policy.conf', `${root}/policy`)
      .replaceAll('/run/lock/', `${root}/`)
      .replaceAll('/home/ubuntu/.cache/google-chrome-headless', `${home}/.cache/google-chrome-headless`)
      .replaceAll('/tmp/node-compile-cache', `${root}/tmp-node-compile-cache`)
      .replaceAll('/var/lib/hwsc/image-cache', `${root}/hwsc-missing`)
      .replaceAll('/home/ubuntu/.npm', `${home}/.npm`)
      .replaceAll('/var/log/apport.log.[1-9]*', `${varLog}/apport.log.[1-9]*`)
      .replaceAll('/var/crash', varCrash)
      .replaceAll('/usr/local/libexec/shared-maintenance/prune-trada-rollbacks.py', helperScript)

    const commands = {
      flock: 'exit 0',
      pgrep: 'exit 1',
      lsof: 'exit 1',
      sudo: 'exit 0',
      ps: busyNpm ? 'echo "npm ci --prefer-offline"' : 'echo "node server.mjs"',
    }
    for (const [name, body] of Object.entries(commands)) {
      await writeFile(path.join(bin, name), `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 })
    }
    const file = path.join(root, 'gc')
    await writeFile(file, script)
    const result = spawnSync('bash', [file], { encoding: 'utf8' })
    const helperCalls = await readFile(helperLog, 'utf8').catch(() => '')
    return {
      ...result,
      helperCalls,
      oldNpmExists: existsSync(oldNpmFile),
      tdsExists: existsSync(tdsFile),
      activeApportExists: existsSync(activeApport),
      oldApportExists: existsSync(oldApport),
      oldCrashExists: existsSync(oldCrash),
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

test('空闲时清理超期 npm 缓存、轮转崩溃日志与调用回滚裁剪，且不触碰 ~/.tds 与活动日志', async () => {
  const r = await run()
  assert.equal(r.status, 0, r.stderr)
  assert.equal(r.oldNpmExists, false)
  assert.equal(r.oldApportExists, false)
  assert.equal(r.oldCrashExists, false)
  assert.equal(r.tdsExists, true)
  assert.equal(r.activeApportExists, true)
  assert.match(r.helperCalls, /--keep 10/)
  assert.match(r.stdout, /storage-gc\|npm-cache\|complete/)
  assert.match(r.stdout, /storage-gc\|crash-logs\|complete\|deleted_apport=1\|deleted_crash=1/)
})

test('活跃 npm 进程时跳过 npm 缓存清理', async () => {
  const r = await run({ busyNpm: true })
  assert.equal(r.status, 0, r.stderr)
  assert.equal(r.oldNpmExists, true)
  assert.equal(r.tdsExists, true)
  assert.match(r.stdout, /storage-gc\|npm-cache\|skipped/)
})

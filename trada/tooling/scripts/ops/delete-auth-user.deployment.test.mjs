import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { linkSync, mkdirSync, readdirSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { chmod, link, lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, rmdir, stat, symlink, unlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'

import {
  assertAccountErasureIdentityCoverage,
  assertStokaErasureSummary,
  assertStokaUserReferenceContract,
  backupExpensesBatchFiles,
  backupBeforeApply,
  backupSqliteDatabase,
  buildStokaApplySql,
  buildStokaOperationLogScrubSql,
  buildStokaRetiredModelAuditScrubSql,
  buildStokaSummarySql,
  buildStokaTargetSnapshotSql,
  expensesTargetFingerprint,
  freezePlatformAccountForDeletion,
  inspectFapiaoRetirementState,
  parseArgs,
  pseudonymizedAuthUserId,
  purgeFormdeskSqlite,
  purgeExpensesSqlite as purgeExpensesSqliteWithDirfd,
  purgePlatformSqlite,
  purgeCalculatorSqlite,
  purgeLabelSqlite,
  purgeSealSqlite,
  readExpensesQuarantineJournal,
  runCli,
  runStokaPsql,
  stokaUserReferenceContract,
  writeAccountErasureCheckpoint,
} from './delete-auth-user.mjs'
import { acquireFeishuIdentityLifecycleLock } from './feishu-identity-lifecycle.mjs'


import {
  targetAuthUserId,
  realGit,
  productionDeployArgs,
  purgeExpensesSqlite,
  withTempSqlite,
  scalar,
  stableMutationPath,
  regularFilesBelow,
  rewriteExpensesJournalPayload,
  runExpensesPurgeCrashChild,
  runAccountErasureCheckpointCrashChild,
  releaseCrashedFixtureLifecycleLock,
  initializeExpensesSchemaFromRuntime,
  currentStokaUserReferenceContractFromSchema,
  createExpensesCoreSchema,
  createPlatformErasureSchema,
  createFormdeskErasureSchema,
  createSealErasureSchema,
  createMinimalAccountErasureFixture,
  shellSingleQuote,
  deployTestEnv,
  writeCommittedDeployGitFixture,
  readDeleteAuthUserSources
} from './delete-auth-user.test-helpers.mjs'

test('deploy production units force production env and secure FormDesk cookies', async () => {
  const script = await readFile(new URL('./deploy-production-remote.sh', import.meta.url), 'utf8')
  const passauthPreflight = await readFile(new URL('./passauth-production-preflight.mjs', import.meta.url), 'utf8')
  const passauthUnit = script.match(/sudo tee \/etc\/systemd\/system\/passauth\.service[\s\S]*?\nPASSAUTH_UNIT/)?.[0] ?? ''
  const formdeskUnit = script.match(/sudo tee \/etc\/systemd\/system\/formdesk\.service[\s\S]*?\nFORMDESK_UNIT/)?.[0] ?? ''

  assert.match(passauthUnit, /Environment=NODE_ENV=production/)
  assert.match(script, /preflight_passauth_production_env/)
  assert.match(script, /node trada\/tooling\/scripts\/ops\/passauth-production-preflight\.mjs/)
  assert.match(passauthPreflight, /PLATFORM_SESSION_COOKIE_SECURE/)
  assert.match(formdeskUnit, /Environment=SESSION_COOKIE_SECURE=true/)
  assert.doesNotMatch(formdeskUnit, /Environment=SESSION_COOKIE_SECURE=false/)
  assert.match(script, /FormDesk login smoke test/)
})

test('deploy waits for every backend and the HTTPS edge before reporting success', async () => {
  const script = await readFile(new URL('./deploy-production-remote.sh', import.meta.url), 'utf8')
  const launcher = await readFile(new URL('./deploy-production.sh', import.meta.url), 'utf8')

  assert.match(script, /wait_for_http_status\(\)/)
  assert.match(script, /systemctl is-active --quiet passauth/)
  assert.match(script, /systemctl is-active --quiet formdesk/)
  assert.match(script, /systemctl is-active --quiet seal/)
  assert.match(script, /systemctl is-active --quiet fapiaorule/)
  assert.match(script, /127\.0\.0\.1:5176\/api\/auth\/me/)
  assert.match(script, /127\.0\.0\.1:8791\/api\/bootstrap/)
  assert.match(script, /127\.0\.0\.1:3000\/api\/health/)
  assert.match(script, /127\.0\.0\.1:8792\/api\/bootstrap/)
  assert.doesNotMatch(script, /127\.0\.0\.1:8793\/internal\/platform\/health/)
  assert.match(script, /assert_fapiaorule_retired/)
  assert.match(script, /https:\/\/127\.0\.0\.1\/trada\/passauth\//)
  assert.match(script, /https:\/\/127\.0\.0\.1\/trada\/formdesk\//)
  assert.match(script, /https:\/\/127\.0\.0\.1\/trada\/stoka\//)
  assert.match(script, /https:\/\/127\.0\.0\.1\/trada\/seal\//)
  assert.match(script, /https:\/\/127\.0\.0\.1\/trada\/fapiao\//)
  assert.match(launcher, /require_value TRADA_PUBLIC_ORIGIN/)
  assert.match(launcher, /wait_for_public_status public-passauth/)
  assert.match(launcher, /wait_for_public_status public-expenses/)
  assert.match(script, /wait_for_http_status public-fapiao-retired/)
  assert.doesNotMatch(launcher, /public-fapiaorule-legacy-redirect/)
  assert.doesNotMatch(launcher.match(/wait_for_public_status\(\)[\s\S]*?^\}/m)?.[0] ?? '', /-k/)
})

test('deploy fails when the configured public-origin certificate or HTTP smoke fails', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-deploy-public-smoke-'))
  const binDir = path.join(tmpdir, 'bin')
  const keyPath = path.join(tmpdir, 'deploy.pem')
  const nginxPath = path.join(tmpdir, 'nginx.conf')

  try {
    await mkdir(binDir)
    await writeFile(keyPath, 'test deploy key\n')
    await writeFile(nginxPath, 'server {}\n')
    await writeFile(path.join(binDir, 'rsync'), '#!/usr/bin/env bash\nexit 0\n')
    await writeFile(path.join(binDir, 'ssh'), '#!/usr/bin/env bash\nprintf "TRADA_DEPLOY_RESULT full - %s\\n" "$TRADA_TEST_COMMIT"\n')
    await writeFile(path.join(binDir, 'curl'), '#!/usr/bin/env bash\necho 000\nexit 60\n')
    const committedDeploy = await writeCommittedDeployGitFixture(binDir)
    await Promise.all(['rsync', 'ssh', 'curl'].map((name) => chmod(path.join(binDir, name), 0o755)))

    const certificateFailure = spawnSync('bash', productionDeployArgs(committedDeploy.head), {
      cwd: process.cwd(),
      encoding: 'utf8',
      env: deployTestEnv({
        binDir,
        committedDeploy,
        keyPath,
        nginxPath,
        tmpdir,
        overrides: {
          'BASH_FUNC_curl%%': '() { printf "000"; return 60; }',
        },
      }),
    })

    assert.notEqual(certificateFailure.status, 0)
    assert.match(certificateFailure.stderr, /public.*trada-selector|trada-selector.*public/i)

    await writeFile(path.join(binDir, 'curl'), '#!/usr/bin/env bash\nprintf "503"\nexit 0\n')
    const httpFailure = spawnSync('bash', productionDeployArgs(committedDeploy.head), {
      cwd: process.cwd(),
      encoding: 'utf8',
      env: deployTestEnv({
        binDir,
        committedDeploy,
        keyPath,
        nginxPath,
        tmpdir,
        overrides: {
          'BASH_FUNC_curl%%': '() { printf "503"; return 0; }',
        },
      }),
    })
    assert.notEqual(httpFailure.status, 0)
    assert.match(httpFailure.stderr, /expected \[200\], got 503/i)
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('deploy rejects an SSH option-like remote before invoking rsync or ssh', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-deploy-remote-injection-'))
  const binDir = path.join(tmpdir, 'bin')
  const keyPath = path.join(tmpdir, 'deploy.pem')
  const nginxPath = path.join(tmpdir, 'nginx.conf')
  const invokedPath = path.join(tmpdir, 'transport-invoked')

  try {
    await mkdir(binDir)
    await writeFile(keyPath, 'test deploy key\n')
    await writeFile(nginxPath, 'server {}\n')
    for (const name of ['rsync', 'ssh']) {
      await writeFile(
        path.join(binDir, name),
        `#!/usr/bin/env bash\nprintf invoked > ${shellSingleQuote(invokedPath)}\nexit 0\n`,
      )
      await chmod(path.join(binDir, name), 0o755)
    }
    await writeFile(path.join(binDir, 'curl'), '#!/usr/bin/env bash\nprintf "200"\n')
    await chmod(path.join(binDir, 'curl'), 0o755)

    const committedDeploy = await writeCommittedDeployGitFixture(binDir)
    const result = spawnSync('bash', productionDeployArgs(committedDeploy.head), {
      cwd: process.cwd(),
      encoding: 'utf8',
      env: deployTestEnv({
        binDir,
        committedDeploy,
        keyPath,
        nginxPath,
        tmpdir,
        overrides: { TRADA_DEPLOY_REMOTE: '-oProxyCommand=touch /tmp/injected' },
      }),
    })

    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /TRADA_DEPLOY_REMOTE.*user@host|invalid deploy remote/i)
    await assert.rejects(readFile(invokedPath), /ENOENT/)
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('Nginx config install refuses to overwrite when the live-config backup fails', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-nginx-backup-failure-'))
  const binDir = path.join(tmpdir, 'bin')
  const sourcePath = path.join(tmpdir, 'new.conf')
  const sitePath = path.join(tmpdir, 'live.conf')
  const missingBackupPath = path.join(tmpdir, 'missing', 'live.conf.bak')

  try {
    await mkdir(binDir)
    await writeFile(sourcePath, 'new config\n')
    await writeFile(sitePath, 'old config\n')
    await writeFile(path.join(binDir, 'sudo'), '#!/usr/bin/env bash\n"$@"\n')
    await chmod(path.join(binDir, 'sudo'), 0o755)

    const result = spawnSync(
      'bash',
      ['trada/tooling/scripts/ops/install-nginx-config.sh', sourcePath, sitePath, missingBackupPath],
      {
        cwd: process.cwd(),
        encoding: 'utf8',
        env: { ...process.env, PATH: `${binDir}:${process.env.PATH ?? ''}` },
      },
    )

    assert.notEqual(result.status, 0)
    assert.equal(await readFile(sitePath, 'utf8'), 'old config\n')
    assert.match(result.stderr, /backup.*failed/i)
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('Nginx candidate copy failure cannot partially overwrite the live config', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-nginx-candidate-copy-failure-'))
  const binDir = path.join(tmpdir, 'bin')
  const sourcePath = path.join(tmpdir, 'new.conf')
  const sitePath = path.join(tmpdir, 'live.conf')
  const backupPath = path.join(tmpdir, 'live.conf.bak')
  const cpCountPath = path.join(tmpdir, 'cp-count')
  const oldConfig = 'server { listen 443; location /trada/ { proxy_pass http://old_trada; } }\n'
  const newConfig = 'server { listen 443; location /trada/ { proxy_pass http://new_trada; } }\n'

  try {
    await mkdir(binDir)
    await writeFile(sourcePath, newConfig)
    await writeFile(sitePath, oldConfig)
    await writeFile(
      path.join(binDir, 'sudo'),
      `#!/usr/bin/env bash
if [[ "$1" == "cp" ]]; then
  count=0
  [[ -f ${shellSingleQuote(cpCountPath)} ]] && count=$(<${shellSingleQuote(cpCountPath)})
  count=$((count + 1))
  printf '%s' "$count" > ${shellSingleQuote(cpCountPath)}
  if [[ "$count" == "2" ]]; then
    destination="\${!#}"
    printf 'partial candidate' > "$destination"
    exit 74
  fi
fi
"$@"
`,
    )
    await chmod(path.join(binDir, 'sudo'), 0o755)

    const result = spawnSync(
      'bash',
      ['trada/tooling/scripts/ops/install-nginx-config.sh', sourcePath, sitePath, backupPath],
      { cwd: process.cwd(), encoding: 'utf8', env: { ...process.env, PATH: `${binDir}:${process.env.PATH ?? ''}` } },
    )

    assert.notEqual(result.status, 0)
    assert.equal(await readFile(sitePath, 'utf8'), oldConfig)
    assert.equal(await readFile(backupPath, 'utf8'), oldConfig)
    assert.match(result.stderr, /candidate.*copy|install failed/i)
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('deploy delegates Nginx replacement to the fail-closed transaction script', async () => {
  const script = await readFile(new URL('./deploy-production-remote.sh', import.meta.url), 'utf8')

  assert.match(script, /bash trada\/tooling\/scripts\/ops\/install-nginx-config\.sh/)
  assert.doesNotMatch(script, /cp -f .*nginx_site.*\|\| true/)
})

test('Nginx config install reports and propagates a restore failure', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-nginx-restore-failure-'))
  const binDir = path.join(tmpdir, 'bin')
  const sourcePath = path.join(tmpdir, 'new.conf')
  const sitePath = path.join(tmpdir, 'live.conf')
  const backupPath = path.join(tmpdir, 'live.conf.bak')
  const cpCountPath = path.join(tmpdir, 'cp-count')
  const oldConfig = 'server { listen 443; location /trada/ { proxy_pass http://old_trada; } }\n'
  const newConfig = 'server { listen 443; location /trada/ { proxy_pass http://new_trada; } }\n'

  try {
    await mkdir(binDir)
    await writeFile(sourcePath, newConfig)
    await writeFile(sitePath, oldConfig)
    await writeFile(
      path.join(binDir, 'sudo'),
      `#!/usr/bin/env bash
if [[ "$1" == "cp" ]]; then
  count=0
  [[ -f ${shellSingleQuote(cpCountPath)} ]] && count=$(<${shellSingleQuote(cpCountPath)})
  count=$((count + 1))
  printf '%s' "$count" > ${shellSingleQuote(cpCountPath)}
  if [[ "$count" == "3" ]]; then exit 73; fi
fi
"$@"
`,
    )
    await writeFile(path.join(binDir, 'nginx'), '#!/usr/bin/env bash\nexit 1\n')
    await Promise.all(['sudo', 'nginx'].map((name) => chmod(path.join(binDir, name), 0o755)))

    const result = spawnSync(
      'bash',
      ['trada/tooling/scripts/ops/install-nginx-config.sh', sourcePath, sitePath, backupPath],
      {
        cwd: process.cwd(),
        encoding: 'utf8',
        env: { ...process.env, PATH: `${binDir}:${process.env.PATH ?? ''}` },
      },
    )

    assert.notEqual(result.status, 0)
    assert.equal(await readFile(sitePath, 'utf8'), newConfig)
    assert.match(result.stderr, /restore failed/i)
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('Nginx config install restores the previous file when validation fails', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-nginx-restore-success-'))
  const binDir = path.join(tmpdir, 'bin')
  const sourcePath = path.join(tmpdir, 'new.conf')
  const sitePath = path.join(tmpdir, 'live.conf')
  const backupPath = path.join(tmpdir, 'live.conf.bak')
  const oldConfig = 'server { listen 443; location /trada/ { proxy_pass http://old_trada; } }\n'
  const newConfig = 'server { listen 443; location /trada/ { proxy_pass http://new_trada; } }\n'

  try {
    await mkdir(binDir)
    await writeFile(sourcePath, newConfig)
    await writeFile(sitePath, oldConfig)
    await writeFile(path.join(binDir, 'sudo'), '#!/usr/bin/env bash\n"$@"\n')
    await writeFile(path.join(binDir, 'nginx'), '#!/usr/bin/env bash\nexit 1\n')
    await Promise.all(['sudo', 'nginx'].map((name) => chmod(path.join(binDir, name), 0o755)))

    const result = spawnSync(
      'bash',
      ['trada/tooling/scripts/ops/install-nginx-config.sh', sourcePath, sitePath, backupPath],
      {
        cwd: process.cwd(),
        encoding: 'utf8',
        env: { ...process.env, PATH: `${binDir}:${process.env.PATH ?? ''}` },
      },
    )

    assert.notEqual(result.status, 0)
    assert.equal(await readFile(sitePath, 'utf8'), oldConfig)
    assert.equal(await readFile(backupPath, 'utf8'), oldConfig)
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('Nginx reload failure atomically restores and reloads the previous config', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-nginx-reload-rollback-'))
  const binDir = path.join(tmpdir, 'bin')
  const sourcePath = path.join(tmpdir, 'new.conf')
  const sitePath = path.join(tmpdir, 'live.conf')
  const backupPath = path.join(tmpdir, 'live.conf.bak')
  const reloadCountPath = path.join(tmpdir, 'reload-count')
  const oldConfig = 'server { listen 443; location /trada/ { proxy_pass http://old_trada; } }\n'
  const newConfig = 'server { listen 443; location /trada/ { proxy_pass http://new_trada; } }\n'

  try {
    await mkdir(binDir)
    await writeFile(sourcePath, newConfig)
    await writeFile(sitePath, oldConfig)
    await writeFile(path.join(binDir, 'sudo'), '#!/usr/bin/env bash\n"$@"\n')
    await writeFile(path.join(binDir, 'nginx'), '#!/usr/bin/env bash\nexit 0\n')
    await writeFile(
      path.join(binDir, 'systemctl'),
      `#!/usr/bin/env bash
count=0
[[ -f ${shellSingleQuote(reloadCountPath)} ]] && count=$(<${shellSingleQuote(reloadCountPath)})
count=$((count + 1))
printf '%s' "$count" > ${shellSingleQuote(reloadCountPath)}
[[ "$count" == "1" ]] && exit 75
exit 0
`,
    )
    await Promise.all(['sudo', 'nginx', 'systemctl'].map((name) => chmod(path.join(binDir, name), 0o755)))

    const result = spawnSync(
      'bash',
      ['trada/tooling/scripts/ops/install-nginx-config.sh', sourcePath, sitePath, backupPath],
      {
        cwd: process.cwd(),
        encoding: 'utf8',
        env: { ...process.env, PATH: `${binDir}:${process.env.PATH ?? ''}` },
      },
    )

    assert.notEqual(result.status, 0)
    assert.equal(await readFile(sitePath, 'utf8'), oldConfig)
    assert.equal(await readFile(backupPath, 'utf8'), oldConfig)
    assert.equal(await readFile(reloadCountPath, 'utf8'), '2')
    assert.match(result.stderr, /reload failed.*restor/i)
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('Nginx replacement rejects a candidate that drops live non-Trada locations', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-nginx-preserve-locations-'))
  const binDir = path.join(tmpdir, 'bin')
  const sourcePath = path.join(tmpdir, 'new.conf')
  const sitePath = path.join(tmpdir, 'live.conf')
  const backupPath = path.join(tmpdir, 'live.conf.bak')
  const oldConfig = `server {
  location /trada/ { proxy_pass http://trada; }
  location   /hwsc/   { proxy_pass http://hwsc; }
  location ~ ^/cogentia/(api|assets)/ { proxy_pass http://cogentia; }
}
`
  const candidateConfig = `server {
  location /trada/ { proxy_pass http://new-trada; }
}
`

  try {
    await mkdir(binDir)
    await writeFile(sourcePath, candidateConfig)
    await writeFile(sitePath, oldConfig)
    await writeFile(path.join(binDir, 'sudo'), '#!/usr/bin/env bash\n"$@"\n')
    await writeFile(path.join(binDir, 'nginx'), '#!/usr/bin/env bash\nexit 0\n')
    await writeFile(path.join(binDir, 'systemctl'), '#!/usr/bin/env bash\nexit 0\n')
    await Promise.all(['sudo', 'nginx', 'systemctl'].map((name) => chmod(path.join(binDir, name), 0o755)))

    const result = spawnSync(
      'bash',
      ['trada/tooling/scripts/ops/install-nginx-config.sh', sourcePath, sitePath, backupPath],
      {
        cwd: process.cwd(),
        encoding: 'utf8',
        env: { ...process.env, PATH: `${binDir}:${process.env.PATH ?? ''}` },
      },
    )

    assert.notEqual(result.status, 0)
    assert.equal(await readFile(sitePath, 'utf8'), oldConfig)
    assert.equal(await readFile(backupPath, 'utf8'), oldConfig)
    assert.match(result.stderr, /non-Trada location.*(?:hwsc|cogentia)|preserv.*location/i)

    const preservingCandidate = `server {
  location /trada/ { proxy_pass http://new-trada; }
  location /hwsc/ { proxy_pass http://hwsc; }
  location   ~   ^/cogentia/(api|assets)/   { proxy_pass http://cogentia; }
}
`
    await writeFile(sourcePath, preservingCandidate)
    const preservingResult = spawnSync(
      'bash',
      ['trada/tooling/scripts/ops/install-nginx-config.sh', sourcePath, sitePath, backupPath],
      {
        cwd: process.cwd(),
        encoding: 'utf8',
        env: { ...process.env, PATH: `${binDir}:${process.env.PATH ?? ''}` },
      },
    )
    assert.equal(preservingResult.status, 0, preservingResult.stderr)
    assert.equal(await readFile(sitePath, 'utf8'), preservingCandidate)
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('Nginx installer fails closed when live-config existence cannot be determined', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-nginx-existence-failure-'))
  const binDir = path.join(tmpdir, 'bin')
  const sourcePath = path.join(tmpdir, 'new.conf')
  const sitePath = path.join(tmpdir, 'live.conf')
  const backupPath = path.join(tmpdir, 'live.conf.bak')
  const mutationMarker = path.join(tmpdir, 'mutation-attempted')

  try {
    await mkdir(binDir)
    await writeFile(sourcePath, 'new config\n')
    await writeFile(sitePath, 'old config\n')
    await writeFile(
      path.join(binDir, 'sudo'),
      `#!/usr/bin/env bash
if [[ "$1" == "test" ]]; then exit 76; fi
printf mutation > ${shellSingleQuote(mutationMarker)}
"$@"
`,
    )
    await chmod(path.join(binDir, 'sudo'), 0o755)

    const result = spawnSync(
      'bash',
      ['trada/tooling/scripts/ops/install-nginx-config.sh', sourcePath, sitePath, backupPath],
      {
        cwd: process.cwd(),
        encoding: 'utf8',
        env: { ...process.env, PATH: `${binDir}:${process.env.PATH ?? ''}` },
      },
    )

    assert.notEqual(result.status, 0)
    assert.equal(await readFile(sitePath, 'utf8'), 'old config\n')
    await assert.rejects(readFile(backupPath), /ENOENT/)
    await assert.rejects(readFile(mutationMarker), /ENOENT/)
    assert.match(result.stderr, /existence check failed/i)
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('deploy production executes the uploaded controller instead of an inline SSH script', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-deploy-preflight-'))
  const binDir = path.join(tmpdir, 'bin')
  const capturePath = path.join(tmpdir, 'ssh-command.txt')
  const keyPath = path.join(tmpdir, 'deploy.pem')
  const nginxPath = path.join(tmpdir, 'nginx.conf')

  try {
    await mkdir(binDir)
    await writeFile(keyPath, 'test deploy key\n')
    await writeFile(nginxPath, 'server {}\n')
    await writeFile(path.join(binDir, 'rsync'), '#!/usr/bin/env bash\nexit 0\n')
    await writeFile(path.join(binDir, 'curl'), '#!/usr/bin/env bash\nurl="${!#}"\ncase "$url" in\n  */trada/buttercheck/api/bootstrap|*/trada/label/api/bootstrap) printf "401" ;;\n  *) printf "200" ;;\nesac\n')
    await writeFile(
      path.join(binDir, 'ssh'),
      `#!/usr/bin/env bash\nfor arg in "$@"; do printf '%s\\0' "$arg"; done > ${shellSingleQuote(capturePath)}\nprintf 'TRADA_DEPLOY_RESULT full - %s\\n' "$TRADA_TEST_COMMIT"\n`,
    )
    const committedDeploy = await writeCommittedDeployGitFixture(binDir)
    await chmod(path.join(binDir, 'rsync'), 0o755)
    await chmod(path.join(binDir, 'ssh'), 0o755)
    await chmod(path.join(binDir, 'curl'), 0o755)

    execFileSync('bash', productionDeployArgs(committedDeploy.head), {
      cwd: process.cwd(),
      env: deployTestEnv({ binDir, committedDeploy, keyPath, nginxPath, tmpdir }),
      stdio: 'pipe',
    })

    const sshArgs = (await readFile(capturePath)).toString('utf8').split('\0').filter(Boolean)
    assert.equal(sshArgs.length, 10)
    assert.deepEqual(sshArgs.slice(0, 9), [
      '-i', keyPath, '-p', '22',
      '-o', 'ServerAliveInterval=30', '-o', 'ServerAliveCountMax=6',
      'deploy@example.invalid',
    ])
    const sshCommand = sshArgs.at(-1) ?? ''
    assert.match(sshCommand, /^incoming=\$\(printf %s [A-Za-z0-9+/=]+ \| base64 -d\); exec bash "\$incoming\/trada\/tooling\/scripts\/ops\/deploy-production-remote\.sh" (?:[A-Za-z0-9+/=]+ ?)+$/)
    const remoteScript = await readFile(new URL('./deploy-production-remote.sh', import.meta.url), 'utf8')
    assert.doesNotMatch(remoteScript, /from \.\/backend\/apps\/platform\/dist-server\/server\/env\.js/)
    assert.doesNotMatch(remoteScript, /node --input-type=module <<NODE/)
    assert.match(remoteScript, /node trada\/tooling\/scripts\/ops\/passauth-production-preflight\.mjs/)

    execFileSync(process.execPath, ['--check', 'trada/tooling/scripts/ops/passauth-production-preflight.mjs'], {
      cwd: process.cwd(),
      stdio: 'pipe',
    })
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('deploy uses real rsync for special-character paths accepted by the systemd path contract', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-deploy-quoting-'))
  const binDir = path.join(tmpdir, 'bin')
  const keyDir = path.join(tmpdir, "keys O'Hare")
  const keyPath = path.join(keyDir, 'deploy key.pem')
  const nginxPath = path.join(tmpdir, "Nginx O'Hare.conf")
  const sshCapturePath = path.join(tmpdir, 'ssh-args.bin')
  const rsyncSshCapturePath = path.join(tmpdir, 'rsync-ssh-args.bin')
  const remoteRsyncCommandCapturePath = path.join(tmpdir, 'remote-rsync-command.txt')
  const remoteRsyncProtocolCapturePath = path.join(tmpdir, 'remote-rsync-protocol.bin')
  const rsyncRelayPath = path.join(tmpdir, 'rsync-relay.mjs')
  const remoteRoot = path.join(tmpdir, "-Trada-O'Hare;exit91")
  const remoteValues = [
    remoteRoot,
    "/var/www/-PassAuth O'Hare",
    "/var/www/selector O'Hare",
    "/var/www/FormDesk O'Hare",
    "/var/www/Seal O'Hare",
    "/var/www/Fapiao O'Hare",
    "/etc/PassAuth-O'Hare/passauth.env",
    "/var/lib/PassAuth O'Hare",
    "/var/lib/FormDesk O'Hare/formdesk.sqlite",
    "/etc/FormDesk-O'Hare/auth-bridge.env",
    "/var/lib/FormDesk O'Hare",
    "/var/lib/Seal O'Hare/seal.sqlite",
    "/var/lib/Seal O'Hare/uploads",
    "/etc/Seal-O'Hare/auth-bridge.env",
    "/var/lib/Fapiao O'Hare/fapiaorule.sqlite",
    "/var/lib/Fapiao O'Hare/uploads",
    "/etc/nginx/sites-available/Trada O'Hare",
    "/etc/nginx/sites-available/Trada O'Hare.bak",
    '1',
  ]
  const expensesValues = [
    "/var/www/Expenses O'Hare",
    "/var/lib/Expenses O'Hare/expenses.sqlite",
    "/var/lib/Expenses O'Hare/uploads",
    "/etc/Expenses-O'Hare/expenses.env",
  ]
  const richerValues = [
    "/var/www/Richer O'Hare",
    "/etc/Richer-O'Hare/richer.env",
    "/var/lib/Richer O'Hare/storage",
    "/var/lib/Richer O'Hare/backups",
  ]
  const calculatorValues = [
    "/var/www/Calculator O'Hare",
    "/var/lib/Calculator O'Hare/calculator.sqlite",
  ]
  const folioValues = [
    "/var/www/Folio O'Hare",
    "/var/lib/Folio O'Hare/folio.sqlite",
  ]
  const buttercheckSqlitePath = "/var/lib/ButterCheck O'Hare/buttercheck-permissions.sqlite"
  const buttercheckWebRoot = "/var/www/ButterCheck O'Hare"
  const labelValues = [
    "/var/www/Label O'Hare",
    "/var/lib/Label O'Hare/label.sqlite",
  ]
  const activeRemoteValues = [
    ...remoteValues.slice(0, 5),
    ...remoteValues.slice(6, 14),
    ...remoteValues.slice(16),
  ]

  try {
    await mkdir(binDir)
    await mkdir(keyDir)
    await mkdir(remoteRoot)
    await writeFile(keyPath, 'test deploy key\n')
    await writeFile(nginxPath, 'server {}\n')
    await writeFile(
      rsyncRelayPath,
      `import { spawn } from 'node:child_process'
import { createWriteStream } from 'node:fs'
import { PassThrough } from 'node:stream'

const [capturePath, remoteCommand] = process.argv.slice(2)
const child = spawn('bash', ['-c', remoteCommand], { stdio: ['pipe', 'pipe', 'inherit'] })
const capture = createWriteStream(capturePath)
const tee = new PassThrough()

process.stdin.pipe(tee)
tee.pipe(child.stdin)
tee.pipe(capture)
child.stdout.pipe(process.stdout)

const childDone = new Promise((resolve, reject) => {
  child.once('error', reject)
  child.once('close', (code) => resolve(code))
})
const captureDone = new Promise((resolve, reject) => {
  capture.once('error', reject)
  capture.once('finish', resolve)
})
const code = await childDone
tee.unpipe(capture)
capture.end()
await captureDone
await new Promise((resolve) => process.stdout.write('', resolve))
process.exit(code ?? 1)
`,
    )
    await writeFile(
      path.join(binDir, 'ssh'),
      `#!/usr/bin/env bash
set -euo pipefail
args=("$@")
index=0
while (( index < \${#args[@]} )); do
  case "\${args[$index]}" in
    -i|-p|-l) index=$((index + 2)) ;;
    *) break ;;
  esac
done
host="\${args[$index]}"
index=$((index + 1))
command_parts=("\${args[@]:$index}")
remote_command="\${command_parts[*]}"

if [[ "$remote_command" == *deploy-production-remote.sh* ]]; then
  for arg in "$@"; do printf '%s\\0' "$arg"; done > ${shellSingleQuote(sshCapturePath)}
  printf 'TRADA_DEPLOY_RESULT full - %s\\n' "$TRADA_TEST_COMMIT"
  exit 0
fi

for arg in "$@"; do printf '%s\\0' "$arg"; done > ${shellSingleQuote(rsyncSshCapturePath)}
printf '%s' "$remote_command" > ${shellSingleQuote(remoteRsyncCommandCapturePath)}
exec ${shellSingleQuote(process.execPath)} ${shellSingleQuote(rsyncRelayPath)} ${shellSingleQuote(remoteRsyncProtocolCapturePath)} "$remote_command"
`,
    )
    await writeFile(path.join(binDir, 'curl'), '#!/usr/bin/env bash\nurl="${!#}"\ncase "$url" in\n  */trada/buttercheck/api/bootstrap|*/trada/label/api/bootstrap) printf "401" ;;\n  *) printf "200" ;;\nesac\n')
    const committedDeploy = await writeCommittedDeployGitFixture(binDir)
    await Promise.all(['ssh', 'curl'].map((name) => chmod(path.join(binDir, name), 0o755)))

    const realRsync = execFileSync('bash', ['-lc', 'command -v rsync'], { encoding: 'utf8' }).trim()
    assert.match(realRsync, /\/rsync$/)

    const result = spawnSync('bash', productionDeployArgs(committedDeploy.head), {
      cwd: process.cwd(),
      encoding: 'utf8',
      env: deployTestEnv({
        binDir,
        committedDeploy,
        keyPath,
        nginxPath,
        tmpdir,
        overrides: {
          TRADA_DEPLOY_REMOTE_ROOT: remoteValues[0],
          TRADA_DEPLOY_SSH_PORT: '2222',
          TRADA_PASSAUTH_WEB_ROOT: remoteValues[1],
          TRADA_SELECTOR_WEB_ROOT: remoteValues[2],
          TRADA_FORMDESK_WEB_ROOT: remoteValues[3],
          TRADA_SEAL_WEB_ROOT: remoteValues[4],
          TRADA_FAPIAORULE_WEB_ROOT: remoteValues[5],
          TRADA_PASSAUTH_ENV_FILE: remoteValues[6],
          TRADA_PASSAUTH_DATA_DIR: remoteValues[7],
          TRADA_FORMDESK_SQLITE_PATH: remoteValues[8],
          TRADA_FORMDESK_AUTH_BRIDGE_ENV_FILE: remoteValues[9],
          TRADA_FORMDESK_DATA_DIR: remoteValues[10],
          TRADA_SEAL_SQLITE_PATH: remoteValues[11],
          TRADA_SEAL_STORAGE_DIR: remoteValues[12],
          TRADA_SEAL_AUTH_BRIDGE_ENV_FILE: remoteValues[13],
          TRADA_FAPIAORULE_SQLITE_PATH: remoteValues[14],
          TRADA_FAPIAORULE_STORAGE_DIR: remoteValues[15],
          TRADA_NGINX_SITE: remoteValues[16],
          TRADA_EXPENSES_WEB_ROOT: expensesValues[0],
          TRADA_EXPENSES_SQLITE_PATH: expensesValues[1],
          TRADA_EXPENSES_STORAGE_DIR: expensesValues[2],
          TRADA_EXPENSES_ENV_FILE: expensesValues[3],
          TRADA_RICHER_WEB_ROOT: richerValues[0],
          TRADA_RICHER_ENV_FILE: richerValues[1],
          TRADA_RICHER_STORAGE_DIR: richerValues[2],
          TRADA_RICHER_BACKUP_DIR: richerValues[3],
          TRADA_CALCULATOR_WEB_ROOT: calculatorValues[0],
          TRADA_CALCULATOR_SQLITE_PATH: calculatorValues[1],
          TRADA_FOLIO_WEB_ROOT: folioValues[0],
          TRADA_FOLIO_SQLITE_PATH: folioValues[1],
          TRADA_BUTTERCHECK_WEB_ROOT: buttercheckWebRoot,
          TRADA_BUTTERCHECK_SQLITE_PATH: buttercheckSqlitePath,
          TRADA_LABEL_WEB_ROOT: labelValues[0],
          TRADA_LABEL_SQLITE_PATH: labelValues[1],
        },
      }),
    })

    const remoteRsyncCommand = await readFile(remoteRsyncCommandCapturePath, 'utf8').catch(() => '<not captured>')
    assert.equal(result.status, 0, `${result.stderr}\nremote rsync command: ${remoteRsyncCommand}`)
    const sshArgs = (await readFile(sshCapturePath)).toString('utf8').split('\0').filter(Boolean)
    const remoteCommand = sshArgs.at(-1) ?? ''
    const encodedArgs = remoteCommand.match(/deploy-production-remote\.sh" ([A-Za-z0-9+/= ]+)$/)?.[1].split(' ') ?? []
    const decodedArgs = encodedArgs.map((value) => Buffer.from(value, 'base64').toString('utf8'))
    assert.equal(decodedArgs.length, 39)
    assert.deepEqual(decodedArgs.slice(0, 16), activeRemoteValues)
    assert.match(decodedArgs[16], /^[a-f0-9]+-[0-9]{8}T[0-9]{6}Z-[0-9]+$/)
    assert.equal(decodedArgs[17], 'https://public.example.invalid')
    assert.deepEqual(decodedArgs.slice(18, 22), expensesValues)
    assert.deepEqual(decodedArgs.slice(22, 25), [remoteValues[5], remoteValues[14], remoteValues[15]])
    assert.deepEqual(decodedArgs.slice(25, 29), richerValues)
    assert.deepEqual(decodedArgs.slice(29, 31), calculatorValues)
    assert.deepEqual(decodedArgs.slice(31, 33), folioValues)
    assert.equal(decodedArgs[33], committedDeploy.head)
    assert.equal(decodedArgs[34], '/var/www/stoka-static')
    assert.equal(decodedArgs[35], buttercheckWebRoot)
    assert.deepEqual(decodedArgs.slice(36, 38), labelValues)
    assert.equal(decodedArgs[38], buttercheckSqlitePath)

    const rsyncSshArgs = (await readFile(rsyncSshCapturePath)).toString('utf8').split('\0').filter(Boolean)
    assert.deepEqual(rsyncSshArgs.slice(0, 8), [
      '-i', keyPath, '-p', '2222',
      '-o', 'ServerAliveInterval=30', '-o', 'ServerAliveCountMax=6',
    ])
    const rsyncSshDestination = rsyncSshArgs.slice(8)
    if (rsyncSshDestination[0] === '-l') {
      assert.deepEqual(rsyncSshDestination.slice(0, 3), ['-l', 'deploy', 'example.invalid'])
    } else if (rsyncSshDestination[0] !== 'deploy@example.invalid') {
      assert.fail(`unexpected rsync ssh destination: ${JSON.stringify(rsyncSshDestination.slice(0, 4))}`)
    }
    const incomingRoot = path.join(remoteRoot, '.trada-deploy', `incoming-${decodedArgs[16]}`)
    const encodedRemoteRoot = Buffer.from(incomingRoot, 'utf8').toString('base64')
    assert.match(remoteRsyncCommand, /cd --/)
    assert.match(remoteRsyncCommand, /base64 -d/)
    assert.ok(remoteRsyncCommand.includes(encodedRemoteRoot))
    assert.ok(!remoteRsyncCommand.includes(remoteRoot))

    const rsyncProtocol = await readFile(remoteRsyncProtocolCapturePath)
    assert.ok(rsyncProtocol.length > 0)
    assert.equal(
      await readFile(path.join(incomingRoot, 'package.json'), 'utf8'),
      execFileSync(realGit, ['show', `${committedDeploy.head}:package.json`], {
        cwd: committedDeploy.repository,
        encoding: 'utf8',
      }),
    )

    const launcher = await readFile(new URL('./deploy-production.sh', import.meta.url), 'utf8')
    assert.match(launcher, /--secluded-args/)
    assert.match(launcher, /--protect-args/)
    assert.match(launcher, /--rsync-path/)
    assert.match(launcher, /"\$remote:\.\/"/)
    assert.doesNotMatch(launcher, /quote_remote_shell_arg/)
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

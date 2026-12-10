import { createHash } from 'node:crypto'
import { verifyManagedNginxRelease } from './verify-preserved-nginx-locations.mjs'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

const installerPath = 'trada/tooling/scripts/ops/install-nginx-config.sh'
const maintenanceGeneratorPath = 'trada/tooling/scripts/ops/create-trada-maintenance-nginx.mjs'
const verifierPath = 'trada/tooling/scripts/ops/verify-preserved-nginx-locations.mjs'
const defaultSharedBody = `
    # A comment with braces must not affect block matching: { ignored }
    if ($request_method = OPTIONS) {
      add_header X-Shared-Guard "quoted { value } # not a comment";
      return 204;
    }
    proxy_set_header X-Shared-Name "shared service";
    proxy_pass http://shared_v1;
  `

function sharedServerConfig({
  extraLocationBlocks = '',
  includeShared = true,
  inheritedDirectives = 'add_header X-Shared-Security same always;',
  listen = '443 ssl',
  serverName = 'shared.example.invalid',
  sharedBody = defaultSharedBody,
  tradaUpstream = 'trada_v1',
  passAuthUpstream = 'passauth_v1',
} = {}) {
  return `server {
  listen ${listen};
  server_name ${serverName};
  ${inheritedDirectives}
  ${includeShared ? `location /shared-service/ {${sharedBody}\n  }` : ''}
  location /trada/ {
    proxy_pass http://${tradaUpstream};
  }
  location = /internal/passauth/verify {
    proxy_pass http://${passAuthUpstream};
  }
  ${extraLocationBlocks}
}
`
}

async function runInstaller({
  candidateConfig,
  liveConfig,
  allowManagedLocationAdditions = false,
  restoreVerifiedSha256 = null,
}) {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-nginx-body-guard-'))
  const binDir = path.join(tmpdir, 'bin')
  const candidatePath = path.join(tmpdir, 'candidate.conf')
  const livePath = path.join(tmpdir, 'live.conf')
  const backupPath = path.join(tmpdir, 'live.conf.bak')
  const nginxMarker = path.join(tmpdir, 'nginx-called')
  const reloadMarker = path.join(tmpdir, 'reload-called')

  await mkdir(binDir)
  await writeFile(candidatePath, candidateConfig)
  await writeFile(livePath, liveConfig)
  await writeFile(path.join(binDir, 'sudo'), '#!/usr/bin/env bash\n"$@"\n')
  await writeFile(
    path.join(binDir, 'nginx'),
    `#!/usr/bin/env bash\nprintf called > ${JSON.stringify(nginxMarker)}\nexit 0\n`,
  )
  await writeFile(
    path.join(binDir, 'systemctl'),
    `#!/usr/bin/env bash\nprintf called > ${JSON.stringify(reloadMarker)}\nexit 0\n`,
  )
  await Promise.all(['sudo', 'nginx', 'systemctl'].map((name) => chmod(path.join(binDir, name), 0o755)))

  const args = [installerPath, candidatePath, livePath, backupPath]
  if (allowManagedLocationAdditions) args.push('--allow-managed-location-additions')
  if (restoreVerifiedSha256) args.push('--restore-verified-sha256', restoreVerifiedSha256)
  const result = spawnSync('bash', args, {
    cwd: process.cwd(),
    encoding: 'utf8',
    env: { ...process.env, PATH: `${binDir}:${process.env.PATH ?? ''}` },
  })

  return {
    backupPath,
    candidatePath,
    cleanup: () => rm(tmpdir, { recursive: true, force: true }),
    livePath,
    nginxMarker,
    reloadMarker,
    result,
  }
}

async function assertRejectedWithoutLiveMutation(candidateConfig, messagePattern) {
  const liveConfig = sharedServerConfig()
  const fixture = await runInstaller({ candidateConfig, liveConfig })

  try {
    assert.notEqual(fixture.result.status, 0)
    assert.match(fixture.result.stderr, messagePattern)
    assert.equal(await readFile(fixture.livePath, 'utf8'), liveConfig)
    assert.equal(await readFile(fixture.backupPath, 'utf8'), liveConfig)
    await assert.rejects(readFile(fixture.nginxMarker), /ENOENT/)
    await assert.rejects(readFile(fixture.reloadMarker), /ENOENT/)
  } finally {
    await fixture.cleanup()
  }
}

test('preserves a complete non-Trada location with nested blocks, quoted braces, and comments', async () => {
  const liveConfig = sharedServerConfig()
  const candidateConfig = sharedServerConfig({
    sharedBody: `
      # Formatting and comments may change without changing the route.
      if   ($request_method = OPTIONS) {
        add_header X-Shared-Guard "quoted { value } # not a comment";
        return 204;
      }
      proxy_set_header X-Shared-Name "shared service";
      proxy_pass http://shared_v1;
    `,
  })
  const fixture = await runInstaller({ candidateConfig, liveConfig })

  try {
    assert.equal(fixture.result.status, 0, fixture.result.stderr)
    assert.equal(await readFile(fixture.livePath, 'utf8'), candidateConfig)
  } finally {
    await fixture.cleanup()
  }
})

test('rejects a same-header non-Trada location whose proxy target changed', async () => {
  await assertRejectedWithoutLiveMutation(
    sharedServerConfig({
      sharedBody: `
        if ($request_method = OPTIONS) {
          add_header X-Shared-Guard "quoted { value } # not a comment";
          return 204;
        }
        proxy_set_header X-Shared-Name "shared service";
        proxy_pass http://shared_v2;
      `,
    }),
    /non-Trada location.*changed|preserv.*non-Trada/i,
  )
})

test('rejects an empty same-header non-Trada location body', async () => {
  await assertRejectedWithoutLiveMutation(
    sharedServerConfig({ sharedBody: '' }),
    /non-Trada location.*changed|preserv.*non-Trada/i,
  )
})

test('rejects omission of a live non-Trada location', async () => {
  await assertRejectedWithoutLiveMutation(
    sharedServerConfig({ includeShared: false }),
    /omits live non-Trada location|preserv.*non-Trada/i,
  )
})

test('rejects a candidate that adds a new non-Trada location', async () => {
  await assertRejectedWithoutLiveMutation(
    sharedServerConfig({
      extraLocationBlocks: `location ~ ^/shared-service/private/ {
    proxy_pass http://candidate_only_override;
  }`,
    }),
    /adds non-Trada location|exactly preserve.*non-Trada/i,
  )
})

test('explicitly allows adding a new Trada-managed location while preserving the live tree', async () => {
  const liveConfig = sharedServerConfig()
  const candidateConfig = sharedServerConfig({
    extraLocationBlocks: `location /trada/new-app/ {
    proxy_pass http://new_app;
  }`,
  })
  const fixture = await runInstaller({ candidateConfig, liveConfig, allowManagedLocationAdditions: true })

  try {
    assert.equal(fixture.result.status, 0, fixture.result.stderr)
    assert.equal(await readFile(fixture.livePath, 'utf8'), candidateConfig)
  } finally {
    await fixture.cleanup()
  }
})

test('adds exact release identity routes while preserving unrelated shared locations', async () => {
  const template = await readFile('docs/ops/nginx-trada-dual-app.conf', 'utf8')
  const blocks = [...template.matchAll(/^    location = \/trada\/[^/]+\/release-metadata\.json \{[\s\S]*?^    \}/gm)].map((match) => match[0])
  const manifest = JSON.parse(await readFile('trada/foundation/shared/src/app-manifest.json', 'utf8'))
  const expectedApps = manifest.apps
    .filter((app) => app.runtimeEnabled && app.key !== 'stoka')
    .map((app) => app.key)
    .sort()
  const routedApps = blocks
    .map((block) => block.match(/^    location = \/trada\/([^/]+)\/release-metadata\.json \{/m)?.[1])
    .sort()
  assert.deepEqual(routedApps, expectedApps)
  assert.ok(blocks.some((block) => block.includes('/trada/folio/release-metadata.json')))
  assert.ok(blocks.some((block) => block.includes('/trada/label/release-metadata.json')))
  assert.ok(blocks.some((block) => block.includes('/trada/pacta/release-metadata.json')))
  const liveConfig = sharedServerConfig()
  const candidateConfig = sharedServerConfig({ extraLocationBlocks: blocks.join('\n').replaceAll('/path/to/trada-web-roots', '/var/www') })
  const fixture = await runInstaller({ candidateConfig, liveConfig, allowManagedLocationAdditions: true })
  try {
    assert.equal(fixture.result.status, 0, fixture.result.stderr)
    const installed = await readFile(fixture.livePath, 'utf8')
    assert.equal(installed, candidateConfig)
    assert.ok(installed.includes(defaultSharedBody))
    assert.equal(await readFile(fixture.backupPath, 'utf8'), liveConfig)
  } finally { await fixture.cleanup() }
})

test('managed-location addition mode still rejects removal of an existing Trada location', async () => {
  const liveConfig = sharedServerConfig()
  const candidateConfig = liveConfig.replace(/\s*location \/trada\/ \{[\s\S]*?\n  \}/, '')
  const fixture = await runInstaller({ candidateConfig, liveConfig, allowManagedLocationAdditions: true })

  try {
    assert.notEqual(fixture.result.status, 0)
    assert.equal(await readFile(fixture.livePath, 'utf8'), liveConfig)
  } finally {
    await fixture.cleanup()
  }
})

test('managed-location addition mode rejects adding Trada routes to a non-Trada server', async () => {
  const unrelatedServer = `server {
  listen 8443;
  server_name unrelated.example.invalid;
  location /shared-only/ { proxy_pass http://shared_only; }
}
`
  const liveConfig = `${sharedServerConfig()}${unrelatedServer}`
  const candidateConfig = liveConfig.replace(
    '  location /shared-only/ { proxy_pass http://shared_only; }',
    `  location /shared-only/ { proxy_pass http://shared_only; }
  location /trada/new-app/ { proxy_pass http://new_app; }`,
  )
  const fixture = await runInstaller({ candidateConfig, liveConfig, allowManagedLocationAdditions: true })

  try {
    assert.notEqual(fixture.result.status, 0)
    assert.equal(await readFile(fixture.livePath, 'utf8'), liveConfig)
  } finally {
    await fixture.cleanup()
  }
})

test('managed-location addition mode rejects nesting a Trada route inside a non-Trada location', async () => {
  const liveConfig = sharedServerConfig()
  const candidateConfig = liveConfig.replace(
    '    proxy_pass http://shared_v1;',
    `    proxy_pass http://shared_v1;
    location ~ ^/trada/new-app/ { proxy_pass http://new_app; }`,
  )
  const fixture = await runInstaller({ candidateConfig, liveConfig, allowManagedLocationAdditions: true })

  try {
    assert.notEqual(fixture.result.status, 0)
    assert.equal(await readFile(fixture.livePath, 'utf8'), liveConfig)
  } finally {
    await fixture.cleanup()
  }
})

test('rejects a candidate that duplicates an existing non-Trada location block', async () => {
  await assertRejectedWithoutLiveMutation(
    sharedServerConfig({
      extraLocationBlocks: `location /shared-service/ {${defaultSharedBody}
  }`,
    }),
    /adds non-Trada location|duplicate.*non-Trada|exactly preserve.*non-Trada/i,
  )
})

test('rejects moving an unchanged non-Trada location to a different parent server', async () => {
  await assertRejectedWithoutLiveMutation(
    sharedServerConfig({ listen: '80', serverName: 'unrelated.example.invalid' }),
    /parent server|listen|server_name|context|preserv.*non-Trada/i,
  )
})

test('rejects inherited parent-server security context drift for non-Trada locations', async () => {
  await assertRejectedWithoutLiveMutation(
    sharedServerConfig({ inheritedDirectives: 'add_header X-Shared-Security changed always;' }),
    /parent server|inherited|context|preserv.*non-Trada/i,
  )
})

test('rejects removal of a server-level include even when the server has only Trada locations', async () => {
  const liveConfig = sharedServerConfig({
    includeShared: false,
    inheritedDirectives: 'include /etc/nginx/shared-server-routes.conf;',
  })
  const candidateConfig = sharedServerConfig({
    includeShared: false,
    inheritedDirectives: '',
  })
  const fixture = await runInstaller({ candidateConfig, liveConfig })

  try {
    assert.notEqual(fixture.result.status, 0)
    assert.match(fixture.result.stderr, /server|include|context|preserv/i)
    assert.equal(await readFile(fixture.livePath, 'utf8'), liveConfig)
    await assert.rejects(readFile(fixture.reloadMarker), /ENOENT/)
  } finally {
    await fixture.cleanup()
  }
})

test('rejects reordering regex locations because Nginx uses first-match order', async () => {
  const first = `location ~ ^/shared/(?:alpha|common)/ {
    proxy_pass http://shared_alpha;
  }`
  const second = `location ~ ^/shared/(?:beta|common)/ {
    proxy_pass http://shared_beta;
  }`
  const liveConfig = sharedServerConfig({ extraLocationBlocks: `${first}\n${second}` })
  const candidateConfig = sharedServerConfig({ extraLocationBlocks: `${second}\n${first}` })
  const fixture = await runInstaller({ candidateConfig, liveConfig })

  try {
    assert.notEqual(fixture.result.status, 0)
    assert.match(fixture.result.stderr, /location.*order|order.*location|preserv/i)
    assert.equal(await readFile(fixture.livePath, 'utf8'), liveConfig)
    await assert.rejects(readFile(fixture.reloadMarker), /ENOENT/)
  } finally {
    await fixture.cleanup()
  }
})

test('rejects swapping duplicate regex headers with different non-Trada bodies', async () => {
  const first = `location ~ ^/shared/common/ {
    proxy_pass http://shared_first;
  }`
  const second = `location ~ ^/shared/common/ {
    proxy_pass http://shared_second;
  }`
  const liveConfig = sharedServerConfig({ extraLocationBlocks: `${first}\n${second}` })
  const candidateConfig = sharedServerConfig({ extraLocationBlocks: `${second}\n${first}` })
  const fixture = await runInstaller({ candidateConfig, liveConfig })

  try {
    assert.notEqual(fixture.result.status, 0)
    assert.match(fixture.result.stderr, /location.*order|order.*location|preserv/i)
    assert.equal(await readFile(fixture.livePath, 'utf8'), liveConfig)
    await assert.rejects(readFile(fixture.reloadMarker), /ENOENT/)
  } finally {
    await fixture.cleanup()
  }
})

test('allows Trada and internal PassAuth location bodies to change', async () => {
  const liveConfig = sharedServerConfig()
  const candidateConfig = sharedServerConfig({
    passAuthUpstream: 'passauth_v2',
    tradaUpstream: 'trada_v2',
  })
  const fixture = await runInstaller({ candidateConfig, liveConfig })

  try {
    assert.equal(fixture.result.status, 0, fixture.result.stderr)
    assert.equal(await readFile(fixture.livePath, 'utf8'), candidateConfig)
  } finally {
    await fixture.cleanup()
  }
})

test('rejects moving a preserved sibling underneath a Trada-managed location', async () => {
  const liveConfig = `server {
  listen 443 ssl;
  server_name shared.example.invalid;
  location /trada/ { proxy_pass http://trada_v1; }
  location /shared-service/ { proxy_pass http://shared_v1; }
}
`
  const candidateConfig = `server {
  listen 443 ssl;
  server_name shared.example.invalid;
  location /trada/ {
    proxy_pass http://trada_v2;
    location /shared-service/ { proxy_pass http://shared_v1; }
  }
}
`
  const fixture = await runInstaller({ candidateConfig, liveConfig })
  try {
    assert.notEqual(fixture.result.status, 0)
    assert.match(fixture.result.stderr, /parent|ancestor|nested|structure|preserv|non-Trada/i)
    assert.equal(await readFile(fixture.livePath, 'utf8'), liveConfig)
  } finally {
    await fixture.cleanup()
  }
})

test('rejects adding, deleting, or reordering Trada location headers while allowing their bodies to vary', async () => {
  const liveConfig = `server {
  listen 443 ssl;
  server_name shared.example.invalid;
  location /trada/ { proxy_pass http://trada_v1; }
  location = /internal/passauth/verify { proxy_pass http://passauth_v1; }
  location /shared-service/ { proxy_pass http://shared_v1; }
  location = /trada/login { proxy_pass http://trada_v1; }
}
`
  const candidateConfig = `server {
  listen 443 ssl;
  server_name shared.example.invalid;
  location = /trada/new-route { proxy_pass http://trada_v2; }
  location /shared-service/ { proxy_pass http://shared_v1; }
  location = /internal/passauth/verify { proxy_pass http://passauth_v2; }
  location /trada/ { proxy_pass http://trada_v2; }
}
`
  const fixture = await runInstaller({ candidateConfig, liveConfig })
  try {
    assert.notEqual(fixture.result.status, 0)
    assert.match(fixture.result.stderr, /root|tree|order|structure|preserv|Trada/i)
    assert.equal(await readFile(fixture.livePath, 'utf8'), liveConfig)
  } finally {
    await fixture.cleanup()
  }
})

test('rejects root directive drift and top-level server reordering even when every server body is unchanged', async () => {
  const serverA = sharedServerConfig({ serverName: 'a.example.invalid' })
  const serverB = sharedServerConfig({ serverName: 'b.example.invalid', listen: '8443 ssl' })
  const liveConfig = `worker_processes auto;\nevents { worker_connections 1024; }\n${serverA}${serverB}`
  for (const [name, candidateConfig] of [
    ['root-directive', liveConfig.replace('worker_processes auto;', 'worker_processes 2;')],
    ['server-order', `worker_processes auto;\nevents { worker_connections 1024; }\n${serverB}${serverA}`],
  ]) {
    const fixture = await runInstaller({ candidateConfig, liveConfig })
    try {
      assert.notEqual(fixture.result.status, 0, name)
      assert.match(fixture.result.stderr, /root|tree|top-level|server|order|preserv/i, name)
      assert.equal(await readFile(fixture.livePath, 'utf8'), liveConfig, name)
      await assert.rejects(readFile(fixture.reloadMarker), /ENOENT/, name)
    } finally {
      await fixture.cleanup()
    }
  }
})

test('verified existing maintenance gate compares exactly on both sides and preserves non-Trada routes', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-nginx-existing-gate-'))
  const normalPath = path.join(tmpdir, 'normal.conf')
  const livePath = path.join(tmpdir, 'live.conf')
  const candidatePath = path.join(tmpdir, 'candidate.conf')
  const normal = sharedServerConfig()
  const verify = (...flags) => spawnSync(process.execPath, [verifierPath, livePath, candidatePath, ...flags], {
    cwd: process.cwd(), encoding: 'utf8',
  })
  try {
    await writeFile(normalPath, normal)
    const generated = spawnSync(process.execPath, [maintenanceGeneratorPath, normalPath, livePath], {
      cwd: process.cwd(), encoding: 'utf8',
    })
    assert.equal(generated.status, 0, generated.stderr)
    const gated = await readFile(livePath, 'utf8')
    await writeFile(candidatePath, gated)
    const missingLiveFlag = verify('--allow-maintenance-gate')
    assert.notEqual(missingLiveFlag.status, 0)
    const sameGate = verify('--allow-live-maintenance-gate', '--allow-maintenance-gate')
    assert.equal(sameGate.status, 0, sameGate.stderr)
    await writeFile(candidatePath, gated.replace('proxy_pass http://shared_v1;', 'proxy_pass http://other_project;'))
    const changedSharedRoute = verify('--allow-live-maintenance-gate', '--allow-maintenance-gate')
    assert.notEqual(changedSharedRoute.status, 0)
    await writeFile(candidatePath, gated.replace('return 503 ', 'return 200 '))
    const weakenedGate = verify('--allow-live-maintenance-gate', '--allow-maintenance-gate')
    assert.notEqual(weakenedGate.status, 0)
    assert.match(weakenedGate.stderr, /gate|503|exact/i)
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('maintenance candidate gates every Trada route while preserving ACME, internal, and other-project routes', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-nginx-maintenance-'))
  const livePath = path.join(tmpdir, 'live.conf')
  const candidatePath = path.join(tmpdir, 'maintenance.conf')
  const liveConfig = `server {
  listen 443 ssl;
  server_name shared.example.invalid;
  location /.well-known/acme-challenge/ { root /var/www/acme; }
  location /hwsc/ { proxy_pass http://hwsc; }
  location /cogentia/ { proxy_pass http://cogentia; }
  location = /internal/passauth/verify { proxy_pass http://passauth; }
  location ~ ^/ { proxy_pass http://shared-generic-regex; }
  location = /trada { return 308 /trada/; }
  location /trada/ {
    proxy_pass http://selector;
    location /trada/formdesk/ { proxy_pass http://formdesk; }
  }
  location ~ ^/trada/(?:stoka|seal)/ { proxy_pass http://apps; }
}
server {
  listen 80;
  server_name shared.example.invalid;
  location /internal/passauth/ { proxy_pass http://passauth-internal; }
  location / { return 308 https://$host$request_uri; }
}
`

  try {
    await writeFile(livePath, liveConfig)
    const generated = spawnSync(process.execPath, [maintenanceGeneratorPath, livePath, candidatePath], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })
    assert.equal(generated.status, 0, generated.stderr)
    const candidate = await readFile(candidatePath, 'utf8')
    assert.match(candidate, /TRADA_MAINTENANCE_GATE/)
    assert.ok((candidate.match(/return 503 "<!doctype html>/g) ?? []).length >= 3)
    const universalGate = 'location ~ ^/trada(?:/|$)(?!folio/internal/consumers/) {'
    const genericRegex = 'location ~ ^/ { proxy_pass http://shared-generic-regex; }'
    assert.ok(candidate.indexOf(universalGate) >= 0)
    assert.ok(candidate.indexOf(universalGate) < candidate.indexOf(genericRegex))
    const verified = spawnSync(process.execPath, [
      verifierPath,
      livePath,
      candidatePath,
      '--allow-maintenance-gate',
    ], { cwd: process.cwd(), encoding: 'utf8' })
    assert.equal(verified.status, 0, verified.stderr)
    const unsafePath = path.join(tmpdir, 'unsafe-maintenance.conf')
    await writeFile(unsafePath, candidate.replace(
      '    return 503 ',
      '    proxy_pass http://unexpected-upstream;\n    return 503 ',
    ))
    const unsafeVerification = spawnSync(process.execPath, [
      verifierPath,
      livePath,
      unsafePath,
      '--allow-maintenance-gate',
    ], { cwd: process.cwd(), encoding: 'utf8' })
    assert.notEqual(unsafeVerification.status, 0)
    assert.match(unsafeVerification.stderr, /exact|gate|503|preserv/i)
    const gatePattern = /^\/trada(?:\/|$)/
    for (const pathname of [
      '/trada/',
      '/trada/formdesk/',
      '/trada/formdesk/api/bootstrap',
      '/trada/stoka/assets/index.js',
      '/trada/seal/api/cases',
    ]) {
      assert.match(pathname, gatePattern)
    }
    for (const pathname of ['/hwsc/', '/cogentia/', '/internal/passauth/verify']) {
      assert.doesNotMatch(pathname, gatePattern)
    }
    const maintenanceBodies = [...candidate.matchAll(/# TRADA_MAINTENANCE_GATE([\s\S]*?)return 503 "<!doctype html>/g)]
    assert.ok(maintenanceBodies.length >= 3)
    for (const [, body] of maintenanceBodies) {
      assert.match(body, /add_header X-Content-Type-Options "nosniff" always;/)
      assert.match(body, /add_header X-Frame-Options "SAMEORIGIN" always;/)
      assert.match(body, /add_header Referrer-Policy "strict-origin-when-cross-origin" always;/)
      assert.match(body, /add_header Strict-Transport-Security "max-age=31536000" always;/)
      assert.match(body, /add_header Content-Security-Policy "default-src 'self';/)
      assert.match(body, /add_header Permissions-Policy "camera=\(\), microphone=\(\), geolocation=\(\), payment=\(\), usb=\(\)" always;/)
    }
    for (const preserved of [
      'location /.well-known/acme-challenge/ { root /var/www/acme; }',
      'location /hwsc/ { proxy_pass http://hwsc; }',
      'location /cogentia/ { proxy_pass http://cogentia; }',
      'location = /internal/passauth/verify { proxy_pass http://passauth; }',
      'location /internal/passauth/ { proxy_pass http://passauth-internal; }',
      genericRegex,
    ]) {
      assert.ok(candidate.includes(preserved), preserved)
    }
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('final candidate can replace a verified live maintenance gate and add a Trada route', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-nginx-maintenance-cutover-'))
  const sourcePath = path.join(tmpdir, 'source.conf')
  const maintenancePath = path.join(tmpdir, 'maintenance.conf')
  const sourceConfig = sharedServerConfig()
  const finalConfig = sharedServerConfig({
    extraLocationBlocks: 'location /trada/new-app/ { proxy_pass http://new_app; }',
  })

  try {
    await writeFile(sourcePath, sourceConfig)
    const generated = spawnSync(process.execPath, [maintenanceGeneratorPath, sourcePath, maintenancePath], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })
    assert.equal(generated.status, 0, generated.stderr)
    const maintenanceConfig = await readFile(maintenancePath, 'utf8')
    const fixture = await runInstaller({
      allowManagedLocationAdditions: true,
      candidateConfig: finalConfig,
      liveConfig: maintenanceConfig,
    })
    try {
      assert.equal(fixture.result.status, 0, fixture.result.stderr)
      assert.equal(await readFile(fixture.livePath, 'utf8'), finalConfig)
    } finally {
      await fixture.cleanup()
    }
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('managed route updates only retire terminal 404 leaves and the 6 Calculator routes, rejecting active app API and internal route removals', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'trada-route-retirement-'))
  const livePath = path.join(directory, 'live.conf')
  const candidatePath = path.join(directory, 'candidate.conf')
  const verify = async (live, candidate, allow = true) => {
    await writeFile(livePath, live)
    await writeFile(candidatePath, candidate)
    return spawnSync(process.execPath, [verifierPath, livePath, candidatePath,
      ...(allow ? ['--allow-managed-location-additions'] : [])], { encoding: 'utf8' })
  }
  const calculatorBlocks = `
  location = /trada/calculator {
    return 308 /trada/calculator/$is_args$args;
  }
  location /trada/calculator/api/ {
    proxy_pass http://127.0.0.1:8796/api/;
  }
  location ~ ^/trada/calculator/assets/.*\\.mjs$ {
    root /var/www;
    try_files $uri =404;
  }
  location /trada/calculator/assets/ {
    root /var/www;
    try_files $uri =404;
  }
  location = /trada/calculator/release-metadata.json {
    root /var/www;
    try_files /calculator/release-metadata.json =404;
  }
  location /trada/calculator/ {
    root /var/www;
    try_files /calculator/index.html =404;
  }`
  try {
    const base = sharedServerConfig()
    const candidate = base.replace('server {', 'server {\n  location /trada/ { return 404; }')

    // 1. Terminal 404 leaf under /trada/ may be retired
    const terminalLive = base.replace('server {', 'server {\n  location /trada/obsolete/ { return 404; }')
    const acceptedTerminal = await verify(terminalLive, candidate)
    assert.equal(acceptedTerminal.status, 0, acceptedTerminal.stderr)

    // 2. All 6 explicitly retired Calculator routes may be removed together when /trada/ 404 fallback remains
    const calculatorLive = base.replace('server {', `server {${calculatorBlocks}`)
    const acceptedCalculator = await verify(calculatorLive, candidate)
    assert.equal(acceptedCalculator.status, 0, acceptedCalculator.stderr)
    // Strict mode (without --allow-managed-location-additions) still rejects removal
    assert.notEqual((await verify(calculatorLive, candidate, false)).status, 0)
    // Removing Calculator without terminal /trada/ 404 fallback must fail
    assert.notEqual((await verify(calculatorLive, base)).status, 0)

    // 3. Negative: removing an active app API leaf or arbitrary /trada/* leaf MUST fail
    for (const activeBlock of [
      'location /trada/folio/api/ { proxy_pass http://127.0.0.1:8797/api/; }',
      'location /trada/expenses/api/ { proxy_pass http://127.0.0.1:8794/api/; }',
      'location /trada/obsolete/ { return 200; }',
      'location /trada/obsolete/ { proxy_pass http://old_app; }',
      'location /trada/obsolete/ { return 308 /trada/obsolete/$is_args$args; }',
      'location /trada/obsolete/ { return 404; add_header X-History keep; }',
      'location /trada/calculator/unexpected/ { proxy_pass http://127.0.0.1:8796/; }',
    ]) {
      const activeLive = base.replace('server {', `server {\n  ${activeBlock}`)
      const result = await verify(activeLive, candidate)
      assert.notEqual(result.status, 0, `expected removal to fail for: ${activeBlock}`)
    }

    // 4. Negative: removing internal PassAuth rejection/API routes MUST fail
    for (const internalBlock of [
      'location /internal/passauth/obsolete/ { return 404; }',
      'location = /internal/passauth/trada/reject { return 404; }',
      'location /internal/passauth/verify-extra { proxy_pass http://passauth_v1; }',
    ]) {
      const internalLive = base.replace('server {', `server {\n  ${internalBlock}`)
      const result = await verify(internalLive, candidate)
      assert.notEqual(result.status, 0, `expected internal removal to fail for: ${internalBlock}`)
    }

    // 5. Negative: non-Trada routes and nested non-Trada blocks inside a retired Calculator route MUST fail
    assert.notEqual((await verify(terminalLive.replace('/trada/obsolete/', '/other-project/obsolete/'), candidate)).status, 0)
    assert.notEqual((await verify(
      base.replace('server {', 'server {\n  location /trada/calculator/ { location /other-project/nested/ { return 200; } }'),
      candidate,
    )).status, 0)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('install-nginx-config supports digest-verified restore for rollback and maintenance re-gating while rejecting digest mismatch', async () => {
  const hash = (text) => `sha256:${createHash('sha256').update(text).digest('hex')}`
  const base = sharedServerConfig({
    extraLocationBlocks: 'location /trada/ { return 404; }',
  })
  const preRetire = base.replace(
    'location /trada/ { return 404; }',
    `location = /trada/calculator { return 308 /trada/calculator/$is_args$args; }
  location /trada/calculator/api/ { proxy_pass http://127.0.0.1:8796/api/; }
  location ~ ^/trada/calculator/assets/.*\\.mjs$ { root /var/www; try_files $uri =404; }
  location /trada/calculator/assets/ { root /var/www; try_files $uri =404; }
  location = /trada/calculator/release-metadata.json { root /var/www; try_files /calculator/release-metadata.json =404; }
  location /trada/calculator/ { root /var/www; try_files /calculator/index.html =404; }
  location /trada/ { return 404; }`,
  )
  const postRetire = base

  // 1. Forward cutover (retiring all 6 Calculator routes) succeeds
  const forward = await runInstaller({
    candidateConfig: postRetire,
    liveConfig: preRetire,
    allowManagedLocationAdditions: true,
  })
  try {
    assert.equal(forward.result.status, 0, forward.result.stderr)
    assert.equal(await readFile(forward.livePath, 'utf8'), postRetire)
  } finally {
    await forward.cleanup()
  }

  // 2. Strict mode rollback without restore digest fails (reproduces the original bug)
  const strictRollback = await runInstaller({
    candidateConfig: preRetire,
    liveConfig: postRetire,
    allowManagedLocationAdditions: false,
  })
  try {
    assert.notEqual(strictRollback.result.status, 0)
    assert.equal(await readFile(strictRollback.livePath, 'utf8'), postRetire)
  } finally {
    await strictRollback.cleanup()
  }

  // 3. Digest-verified rollback restores pre-retirement routes cleanly
  const verifiedRollback = await runInstaller({
    candidateConfig: preRetire,
    liveConfig: postRetire,
    restoreVerifiedSha256: hash(preRetire),
  })
  try {
    assert.equal(verifiedRollback.result.status, 0, verifiedRollback.result.stderr)
    assert.equal(await readFile(verifiedRollback.livePath, 'utf8'), preRetire)
  } finally {
    await verifiedRollback.cleanup()
  }

  // 4. Digest-verified maintenance re-gating restores 503 gate after forward cutover
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-nginx-restore-gate-'))
  try {
    const prePath = path.join(tmpdir, 'pre.conf')
    const gatePath = path.join(tmpdir, 'gate.conf')
    await writeFile(prePath, preRetire)
    const gen = spawnSync(process.execPath, [maintenanceGeneratorPath, prePath, gatePath], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })
    assert.equal(gen.status, 0, gen.stderr)
    const gateConfig = await readFile(gatePath, 'utf8')

    const verifiedRegate = await runInstaller({
      candidateConfig: gateConfig,
      liveConfig: postRetire,
      restoreVerifiedSha256: hash(gateConfig),
    })
    try {
      assert.equal(verifiedRegate.result.status, 0, verifiedRegate.result.stderr)
      assert.equal(await readFile(verifiedRegate.livePath, 'utf8'), gateConfig)
    } finally {
      await verifiedRegate.cleanup()
    }

    // 5. Digest mismatch MUST be rejected without mutating live config
    const wrongDigest = await runInstaller({
      candidateConfig: preRetire,
      liveConfig: postRetire,
      restoreVerifiedSha256: hash(postRetire),
    })
    try {
      assert.notEqual(wrongDigest.result.status, 0)
      assert.match(wrongDigest.result.stderr, /digest mismatch/i)
      assert.equal(await readFile(wrongDigest.livePath, 'utf8'), postRetire)
    } finally {
      await wrongDigest.cleanup()
    }
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('full release verifies both Nginx inventories and preserves existing routes', () => {
  const hash = config => `sha256:${createHash('sha256').update(config).digest('hex')}`
  const live = 'server { location = /trada/ { return 200; } location /other/ { return 200; } }'
  const candidate = live.replace('server {', 'server { location = /trada/install.js { return 200; }')
  assert.doesNotThrow(() => verifyManagedNginxRelease(live, candidate, hash(live), hash(candidate)))
  assert.throws(() => verifyManagedNginxRelease(live, candidate, hash(candidate), hash(candidate)), /inventories/)
  const changedTrada = candidate.replace('/trada/ { return 200;', '/trada/ { return 403;')
  assert.throws(() => verifyManagedNginxRelease(live, changedTrada, hash(live), hash(changedTrada)), /edited an existing/)
  const changedShared = candidate.replace('/other/ { return 200;', '/other/ { return 403;')
  assert.throws(() => verifyManagedNginxRelease(live, changedShared, hash(live), hash(changedShared)), /existing directive/)
})

test('managed location additions allow upgrading a Trada TLS listen directive to http2 while rejecting port or non-Trada changes', async () => {
  const liveConfig = sharedServerConfig({ listen: '443 ssl default_server' })
  const http2Candidate = sharedServerConfig({ listen: '443 ssl http2 default_server' })
  const accepted = await runInstaller({ candidateConfig: http2Candidate, liveConfig, allowManagedLocationAdditions: true })
  try {
    assert.equal(accepted.result.status, 0, accepted.result.stderr)
    assert.equal(await readFile(accepted.livePath, 'utf8'), http2Candidate)
  } finally {
    await accepted.cleanup()
  }

  const wrongPort = sharedServerConfig({ listen: '8443 ssl http2 default_server' })
  const rejectedPort = await runInstaller({ candidateConfig: wrongPort, liveConfig, allowManagedLocationAdditions: true })
  try {
    assert.notEqual(rejectedPort.result.status, 0)
    assert.equal(await readFile(rejectedPort.livePath, 'utf8'), liveConfig)
  } finally {
    await rejectedPort.cleanup()
  }

  const nonTradaLive = 'server {\n  listen 443 ssl;\n  location /other/ { return 200; }\n}\n'
  const nonTradaCandidate = 'server {\n  listen 443 ssl http2;\n  location /other/ { return 200; }\n}\n'
  const rejectedNonTrada = await runInstaller({ candidateConfig: nonTradaCandidate, liveConfig: nonTradaLive, allowManagedLocationAdditions: true })
  try {
    assert.notEqual(rejectedNonTrada.result.status, 0)
    assert.equal(await readFile(rejectedNonTrada.livePath, 'utf8'), nonTradaLive)
  } finally {
    await rejectedNonTrada.cleanup()
  }
})

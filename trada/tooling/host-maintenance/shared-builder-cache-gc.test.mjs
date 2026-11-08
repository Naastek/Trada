import { test } from 'node:test'
import { existsSync } from 'node:fs'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

async function run({ busy = false, locked = false, size = '1GB', fallback = false, failure = false } = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'builder-gc-'))
  try {
    const bin = path.join(root, 'bin')
    await mkdir(bin)
    const log = path.join(root, 'calls')
    const count = path.join(root, 'count')
    const script = (await readFile(new URL('./shared-builder-cache-gc', import.meta.url), 'utf8'))
      .replace('PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin', `PATH="${bin}:$PATH"`)
      .replaceAll('/etc/shared-project-backup-policy.conf', `${root}/policy`)
      .replaceAll('/run/lock/', `${root}/`)
      .replaceAll('/opt/trada/.trada-deploy/deploy.lock', `${root}/deploy.lock`)
      .replaceAll('/tmp/cogentia-release-cogentia-staging.lock', `${root}/cogentia.lock`)
    await writeFile(path.join(root, 'deploy.lock'), '')
    if (locked) await mkdir(path.join(root, 'cogentia.lock'))
    const commands = {
      flock: 'exit 0',
      stat: 'echo 1:2',
      ps: busy ? 'echo "docker compose build backend"' : 'echo "node server.mjs"',
      docker: `
printf '%s\n' "$*" >> '${log}'
if [[ "$1 $2 $3" == 'system df --format' ]]; then
  n=0; [[ ! -f '${count}' ]] || n="$(cat '${count}')"
  echo $((n+1)) > '${count}'
  if (( n == 0 )); then echo 'Build Cache|${size}'
  elif [[ '${fallback}' == true && "$n" == 1 ]]; then echo 'Build Cache|6GB'
  else echo 'Build Cache|2GB'; fi
elif [[ "$1 $2" == 'buildx prune' ]]; then
  [[ '${failure}' != true ]] || exit 1
else exit 99; fi`,
    }
    for (const [name, body] of Object.entries(commands)) await writeFile(path.join(bin, name), `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 })
    const file = path.join(root, 'gc')
    await writeFile(file, script)
    const result = spawnSync('bash', [file], { encoding: 'utf8' })
    const calls = await readFile(log, 'utf8').catch(() => '')
    const lockPresent = existsSync(path.join(root, 'cogentia.lock'))
    return { ...result, calls, lockPresent }
  } finally { await rm(root, { recursive: true, force: true }) }
}
test('目标内保留热缓存且退出释放自己取得的锁', async () => {
  const r = await run(); assert.equal(r.status, 0); assert.doesNotMatch(r.calls, /prune/); assert.equal(r.lockPresent, false)
})
test('忙碌构建跳过，无 Docker 调用', async () => {
  const r = await run({ busy: true }); assert.equal(r.status, 75); assert.equal(r.calls, ''); assert.equal(r.lockPresent, false)
})
test('其他发布持锁时跳过，保留他人的锁', async () => {
  const r = await run({ locked: true }); assert.equal(r.status, 75); assert.equal(r.calls, ''); assert.equal(r.lockPresent, true)
})
test('超容量使用默认 builder，未达目标执行回退，仅使用缓存命令', async () => {
  const r = await run({ size: '16GB', fallback: true }); assert.equal(r.status, 0)
  assert.match(r.calls, /buildx prune --builder default --all --max-used-space 4GB --reserved-space 2GB/)
  assert.match(r.calls, /buildx prune --builder default --all --filter until=24h/)
  assert.match(r.stdout, /after_bytes=2000000000/)
  assert.doesNotMatch(r.calls, /image|volume|system prune/)
})
test('Docker 失败如实失败并释放目录锁', async () => {
  const r = await run({ size: '16GB', failure: true }); assert.equal(r.status, 1); assert.equal(r.lockPresent, false)
})

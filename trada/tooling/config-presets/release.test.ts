import assert from 'node:assert/strict'
import { readFile, mkdtemp, cp, rm, writeFile, mkdir, chmod, stat, readdir, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { resolveReleaseMetadata } from '../scripts/release/resolve-release-metadata.mjs'
import { createTradaReleasePlugin, precompressStaticAssets, renderReleaseLauncher, copyLauncherTypography, publicReleaseMetadata, publicReleaseIdentity, serveSharedFontAsset } from './release.ts'
import { gunzipSync } from 'node:zlib'

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url))

test('selector bundles foundation rules and resolves fonts through public selector paths', async () => {
  const output = await mkdtemp(join(tmpdir(), 'trada-selector-fonts-'))
  try {
    await cp(join(repoRoot, 'frontend/apps/platform/static/styles.css'), join(output, 'styles.css'))
    await copyLauncherTypography(repoRoot, output)
    const css = await readFile(join(output, 'styles.css'), 'utf8')
    assert.match(css, /@import "\.\/foundation.css"/)
    const foundation = await readFile(join(output, 'foundation.css'), 'utf8')
    assert.deepEqual([...foundation.matchAll(/@import\s+["']([^"']+)["'];/g)].map(([, file]) => file), ['./typography.css'])
    let previous = foundation.indexOf('@import "./typography.css";')
    for (const file of ['tokens.css', 'base.css', 'authentication.css', 'inputs.css']) {
      const source = await readFile(join(repoRoot, 'trada/design-system/src/styles', file), 'utf8')
      const position = foundation.indexOf(source)
      assert.ok(position > previous, `Missing or out of order: ${file}`)
      previous = position
    }
    assert.match(foundation, /--trada-ref-green-700: #1c4a3f/)
    assert.match(foundation, /--color-brand: var\(--trada-ref-green-700\)/)
    assert.doesNotMatch(css, /@trada|packages\/ui|https?:/)
    const typography = await readFile(join(output, 'typography.css'), 'utf8')
    const imports = [...typography.matchAll(/@import "(.+)";/g)]
    assert.equal(imports.length, 6)
    for (const [, relative] of imports) {
      const facePath = join(output, relative)
      const faces = await readFile(facePath, 'utf8')
      const matches = [...faces.matchAll(/url\(\/trada\/fonts\/([a-z0-9-]+)\/([^)]*)\)/g)]
      assert.ok(matches.length > 0, `Expected shared /trada/fonts/ URLs in ${relative}`)
      for (const [, family, file] of matches) {
        const font = await readFile(join(output, 'fonts', family, file))
        assert.equal(font.subarray(0, 4).toString(), 'wOF2')
      }
    }
    await writeFile(join(output, 'styles.css'), 'body {}')
    await assert.rejects(copyLauncherTypography(repoRoot, output), /exactly once/)
  } finally {
    await rm(output, { recursive: true, force: true })
  }
})

test('every runtime frontend injects release metadata at build and development startup', async () => {
  const manifest = JSON.parse(await readFile(new URL('../../foundation/shared/src/app-manifest.json', import.meta.url), 'utf8'))
  for (const app of manifest.apps.filter((app: { runtimeEnabled: boolean }) => app.runtimeEnabled)) {
    const config = await readFile(`${repoRoot}/${app.frontend.workspace}/vite.config.ts`, 'utf8')
    assert.match(config, /import \{ createTradaReleasePlugin \} from/)
    assert.match(config, /plugins:.*createTradaReleasePlugin\(/)
    assert.ok(config.includes(`appKey: '${app.key}'`))
  }
})

test('browser and public artifacts retain only version identity', async () => {
  const metadata = resolveReleaseMetadata({ repoRoot, includeWorkingTree: true })
  const publicMetadata = publicReleaseMetadata(metadata, 'stoka')
  assert.equal(publicMetadata.source.commit, metadata.source.commit)
  assert.doesNotMatch(JSON.stringify(publicMetadata), /subject|history/)
  const identity = publicReleaseIdentity(metadata, 'stoka')
  assert.equal(identity.app.key, 'stoka')
  assert.equal(identity.source.commit, metadata.source.commit)
})

test('launcher and compiled application use one release identity with the external session script', async () => {
  const metadata = await resolveReleaseMetadata({ repoRoot, includeWorkingTree: true })
  const template = await readFile(new URL('../../../frontend/apps/platform/static/index.html', import.meta.url), 'utf8')
  const result = renderReleaseLauncher(template, metadata)
  assert.ok(result.includes(`Trada v${metadata.trada.version}`))
  assert.ok(result.includes(metadata.source.commit))
  assert.doesNotMatch(result, /版本信息待构建/)
  assert.match(result, /<script type="module" src="\/trada\/install\.js"><\/script>/)
  assert.doesNotMatch(result, /<script>/)
  assert.throws(() => renderReleaseLauncher('<html></html>', metadata), /exactly one/)
  assert.throws(() => renderReleaseLauncher(template + template, metadata), /exactly one/)
})

test('build refuses a release identity from a different confirmed production commit', async () => {
  const previous = process.env.TRADA_RELEASE_COMMIT
  try {
    process.env.TRADA_RELEASE_COMMIT = '0'.repeat(40)
    const plugin = createTradaReleasePlugin({ repoRoot })
    assert.equal(typeof plugin.config, 'function')
    const configure = plugin.config as (config: object, environment: object) => Promise<unknown>
    await assert.rejects(configure({}, { command: 'build', mode: 'production' }), /confirmed production commit/)
  } finally {
    if (previous === undefined) delete process.env.TRADA_RELEASE_COMMIT
    else process.env.TRADA_RELEASE_COMMIT = previous
  }
})

test('createTradaReleasePlugin emits clean release-metadata.json when only .ai-memory/ is modified', async () => {
  const { execFileSync } = await import('node:child_process')
  const { build } = await import('vite')
  const temporary = await realpath(await mkdtemp(join(tmpdir(), 'trada-release-clean-memory-')))
  const previous = process.env.TRADA_RELEASE_COMMIT
  try {
    const git = (...args: string[]) => execFileSync('git', ['-C', temporary, ...args], { encoding: 'utf8' }).trim()
    git('init', '-q')
    git('config', 'user.name', 'Test')
    git('config', 'user.email', 'test@example.invalid')
    await mkdir(join(temporary, 'trada/foundation/shared/src'), { recursive: true })
    await cp(join(repoRoot, 'trada/foundation/shared/src/app-manifest.json'), join(temporary, 'trada/foundation/shared/src/app-manifest.json'))
    await mkdir(join(temporary, '.ai-memory/roles'), { recursive: true })
    await writeFile(join(temporary, '.ai-memory/roles/Builder-Neon.md'), '# init\n')
    git('add', '.')
    git('commit', '-qm', 'chore: init fixture')
    const baseline = git('rev-parse', 'HEAD')
    const manifest = JSON.parse(await readFile(join(temporary, 'trada/foundation/shared/src/app-manifest.json'), 'utf8'))
    const runtimeApps = manifest.apps.filter((app: { runtimeEnabled: boolean }) => app.runtimeEnabled)
    await writeFile(
      join(temporary, 'trada/foundation/shared/releaseVersionPolicy.json'),
      JSON.stringify({
        schemaVersion: 1,
        baselineCommit: baseline,
        trada: { version: '1.0.0' },
        apps: Object.fromEntries(runtimeApps.map((app: { key: string }) => [app.key, { version: '1.0.0', lastChangedCommit: baseline, lastChangedAt: '2026-01-01T00:00:00Z' }])),
        allAppsPaths: [],
        ignoredPaths: ['trada/foundation/shared/releaseVersionPolicy.json'],
        sharedPaths: {},
        appPaths: {},
      }),
    )
    const appRoot = join(temporary, 'app')
    await mkdir(appRoot, { recursive: true })
    await writeFile(join(appRoot, 'index.html'), '<html><body>Clean release fixture</body></html>')
    await writeFile(join(temporary, '.gitignore'), 'app/dist/\n')
    git('add', '.')
    git('commit', '-qm', 'chore: pin policy')
    const head = git('rev-parse', 'HEAD')

    // Dirty only .ai-memory/
    await writeFile(join(temporary, '.ai-memory/roles/Builder-Neon.md'), '# modified memory\n')
    process.env.TRADA_RELEASE_COMMIT = head

    await build({
      configFile: false,
      root: appRoot,
      logLevel: 'silent',
      build: { outDir: 'dist' },
      plugins: [createTradaReleasePlugin({ appKey: 'pacta', repoRoot: temporary })],
    })
    const emitted = JSON.parse(await readFile(join(appRoot, 'dist/release-metadata.json'), 'utf8'))
    assert.equal(emitted.source.dirty, false)
    assert.equal(emitted.source.kind, 'git')
    assert.equal(emitted.source.commit, head)
  } finally {
    if (previous === undefined) delete process.env.TRADA_RELEASE_COMMIT
    else process.env.TRADA_RELEASE_COMMIT = previous
    await rm(temporary, { recursive: true, force: true })
  }
})


test('real Vite build makes restrictive copied public assets readable and excludes selector test sources', async () => {
  const { build } = await import('vite')
  const temporary = await realpath(await mkdtemp(join(tmpdir(), 'trada-public-build-')))
  try {
    const appRoot = join(temporary, 'app')
    await mkdir(join(appRoot, 'public'), { recursive: true })
    await writeFile(join(appRoot, 'index.html'), '<html><body>Public fixture</body></html>')
    await writeFile(join(appRoot, 'public', 'favicon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>', { mode: 0o600 })
    await cp(join(repoRoot, 'frontend/apps/platform/static'), join(appRoot, 'static'), { recursive: true })
    await chmod(join(appRoot, 'static/styles.css'), 0o600)
    await build({ configFile: false, root: appRoot, logLevel: 'silent', build: { outDir: 'dist' },
      plugins: [createTradaReleasePlugin({ repoRoot, launcher: true })] })
    for (const relative of ['dist/favicon.svg', 'dist-selector/styles.css', 'dist-selector/index.html', 'dist-selector/typography.css']) {
      assert.equal((await stat(join(appRoot, relative))).mode & 0o777, 0o644, relative)
    }
    const install = await readFile(join(appRoot, 'dist-selector/install.js'), 'utf8')
    assert.match(install, /function installMobileRefresh\(/)
    assert.match(install, /installMobileRefresh\(retrySession\)/)
    assert.equal((await stat(join(appRoot, 'dist-selector/fonts'))).mode & 0o777, 0o755)
    assert.ok(!(await readdir(join(appRoot, 'dist-selector'))).some(name => name.endsWith('.test.mjs')))
    assert.equal((await stat(join(appRoot, 'public/favicon.svg'))).mode & 0o777, 0o600)
    assert.equal((await stat(join(appRoot, 'static/styles.css'))).mode & 0o777, 0o600)
  } finally { await rm(temporary, { recursive: true, force: true }) }
})

test('serveSharedFontAsset serves shared woff2 files with immutable caching and face.css with no-cache', async () => {
  const invoke = async (url: string, method = 'GET') => {
    let status = 0
    let headers: Record<string, string | number> = {}
    let body: Buffer | undefined
    const handled = await serveSharedFontAsset(
      { url, method } as never,
      {
        writeHead(code: number, responseHeaders: Record<string, string | number> = {}) {
          status = code
          headers = responseHeaders
          return this
        },
        end(chunk?: Buffer) {
          body = chunk
        },
      } as never,
      repoRoot,
    )
    return { handled, status, headers, body }
  }

  const woff2 = await invoke('/trada/fonts/hanken-grotesk/hanken-grotesk-latin-wght-normal.woff2')
  assert.equal(woff2.handled, true)
  assert.equal(woff2.status, 200)
  assert.equal(woff2.headers['Content-Type'], 'font/woff2')
  assert.equal(woff2.headers['Cache-Control'], 'public, max-age=31536000, immutable')
  assert.equal(woff2.body?.subarray(0, 4).toString(), 'wOF2')

  const face = await invoke('/trada/fonts/hanken-grotesk/face.css')
  assert.equal(face.handled, true)
  assert.equal(face.status, 200)
  assert.equal(face.headers['Content-Type'], 'text/css; charset=utf-8')
  assert.equal(face.headers['Cache-Control'], 'no-cache')

  const unrelated = await invoke('/trada/formdesk/assets/app.js')
  assert.equal(unrelated.handled, false)
})

test('precompressStaticAssets generates valid level-9 .gz siblings for compressible assets >= 1024B and skips index.html / small files', async () => {
  const temporary = await realpath(await mkdtemp(join(tmpdir(), 'trada-precompress-')))
  try {
    await mkdir(join(temporary, 'assets'), { recursive: true })
    const largeJs = `export const payload = ${JSON.stringify('trada-static-precompress-'.repeat(120))}\n`
    const smallJs = 'export const small = 1\n'
    await writeFile(join(temporary, 'index.html'), '<html><body>' + 'x'.repeat(2000) + '</body></html>')
    await writeFile(join(temporary, 'release-metadata.json'), '{"ok":true}')
    await writeFile(join(temporary, 'assets', 'index-AbCd1234.js'), largeJs)
    await writeFile(join(temporary, 'assets', 'tiny-AbCd1234.js'), smallJs)
    await writeFile(join(temporary, 'assets', 'font-AbCd1234.woff2'), Buffer.alloc(4096, 7))

    const generated = await precompressStaticAssets(temporary, { onlyAssetsDir: true })
    assert.deepEqual(generated, ['assets/index-AbCd1234.js.gz'])
    const gzBytes = await readFile(join(temporary, 'assets', 'index-AbCd1234.js.gz'))
    assert.ok(gzBytes.byteLength < Buffer.byteLength(largeJs))
    assert.equal(gunzipSync(gzBytes).toString('utf8'), largeJs)
    assert.ok(!(await readdir(temporary)).includes('index.html.gz'))
  } finally {
    await rm(temporary, { recursive: true, force: true })
  }
})

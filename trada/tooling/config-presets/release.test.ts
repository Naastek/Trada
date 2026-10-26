import assert from 'node:assert/strict'
import { readFile, mkdtemp, cp, rm, writeFile, mkdir, chmod, stat, readdir, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { resolveReleaseMetadata } from '../scripts/release/resolve-release-metadata.mjs'
import { createTradaReleasePlugin, renderReleaseLauncher, copyLauncherTypography, publicReleaseMetadata, publicReleaseIdentity, PUBLIC_RELEASE_HISTORY_LIMIT } from './release.ts'

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url))

test('copied selector resolves every typography import and font without another App or external host', async () => {
  const output = await mkdtemp(join(tmpdir(), 'trada-selector-fonts-'))
  try {
    await cp(join(repoRoot, 'frontend/apps/platform/static/styles.css'), join(output, 'styles.css'))
    await copyLauncherTypography(repoRoot, output)
    const css = await readFile(join(output, 'styles.css'), 'utf8')
    assert.match(css, /@import "\.\/foundation.css"/)
    const foundation = await readFile(join(output, 'foundation.css'), 'utf8')
    assert.equal(foundation, await readFile(join(repoRoot, 'trada/design-system/src/styles/foundation.css'), 'utf8'))
    assert.match(foundation, /@import "\.\/typography.css"/)
    // The compatibility entry must ship its complete local dependency graph.
    const visited = new Set<string>()
    async function verifyImports(file: string): Promise<void> {
      if (visited.has(file)) return
      visited.add(file)
      const content = await readFile(join(output, file), 'utf8')
      assert.equal(content, await readFile(join(repoRoot, 'trada/design-system/src/styles', file), 'utf8'))
      for (const [, dependency] of content.matchAll(/@import\s+["']([^"']+)["'];/g)) {
        await verifyImports(join(file, '..', dependency))
      }
    }
    await verifyImports('foundation.css')
    for (const file of ['tokens.css', 'base.css', 'authentication.css', 'inputs.css']) assert.ok(visited.has(file))
    const tokens = await readFile(join(output, 'tokens.css'), 'utf8')
    assert.match(tokens, /--trada-ref-green-700: #1c4a3f/)
    assert.match(tokens, /--color-brand: var\(--trada-ref-green-700\)/)
    assert.doesNotMatch(css, /@trada|packages\/ui|https?:/)
    const typography = await readFile(join(output, 'typography.css'), 'utf8')
    const imports = [...typography.matchAll(/@import "(.+)";/g)]
    assert.equal(imports.length, 6)
    for (const [, relative] of imports) {
      const facePath = join(output, relative)
      const faces = await readFile(facePath, 'utf8')
      for (const [, file] of faces.matchAll(/url\(\.\/([^)]*)\)/g)) {
        const font = await readFile(join(facePath, '..', file))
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

test('browser history is bounded to the current App and the public identity excludes subjects', async () => {
  const metadata = await resolveReleaseMetadata({ repoRoot, includeWorkingTree: true })
  const entry = metadata.history[0]
  const expanded = { ...metadata, history: [
    ...Array.from({ length: 120 }, () => ({ ...entry, apps: ['stoka'], subject: 'Stoka change' })),
    { ...entry, apps: ['seal'], subject: 'Unrelated Seal change' },
  ] }
  const publicMetadata = publicReleaseMetadata(expanded, 'stoka')
  assert.equal(publicMetadata.history.length, PUBLIC_RELEASE_HISTORY_LIMIT)
  assert.equal(publicMetadata.historyTotal, 120)
  assert.ok(publicMetadata.history.every((record) => record.apps.includes('stoka')))
  assert.doesNotMatch(JSON.stringify(publicMetadata), /Unrelated Seal change/)
  const separated = publicReleaseMetadata({ ...metadata, history: [
    { ...entry, apps: ['stoka', 'seal'], originalSubject: 'developer storage refactor',
      subject: '混合提交说明', appVersions: { stoka: '1.0.1', seal: '1.0.2' },
      appSubjects: { stoka: '可按仓库筛选库存。', seal: '印章清单显示图片预览。' } },
    { ...entry, apps: ['stoka'], subject: '内部维护', appSubjects: { stoka: null } },
  ] }, 'stoka')
  assert.equal(separated.historyTotal, 1)
  assert.equal(separated.history[0].subject, '可按仓库筛选库存。')
  assert.deepEqual(separated.history[0].apps, ['stoka'])
  assert.deepEqual(separated.history[0].appVersions, { stoka: '1.0.1' })
  assert.doesNotMatch(JSON.stringify(separated), /印章清单|混合提交说明|developer storage|内部维护/)
  const identity = publicReleaseIdentity(expanded, 'stoka')
  assert.equal(identity.app.key, 'stoka')
  assert.equal(identity.source.commit, metadata.source.commit)
  assert.doesNotMatch(JSON.stringify(identity), /subject|history|integrity/)
})

test('launcher and compiled application use one release identity without changing the inline CSP script', async () => {
  const metadata = await resolveReleaseMetadata({ repoRoot, includeWorkingTree: true })
  const template = await readFile(new URL('../../../frontend/apps/platform/static/index.html', import.meta.url), 'utf8')
  const result = renderReleaseLauncher(template, metadata)
  assert.ok(result.includes(`Trada v${metadata.trada.version}`))
  assert.ok(result.includes(metadata.source.commit))
  assert.doesNotMatch(result, /版本信息待构建/)
  assert.equal(result.match(/<script>[\s\S]*?<\/script>/)?.[0], template.match(/<script>[\s\S]*?<\/script>/)?.[0])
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
    assert.equal((await stat(join(appRoot, 'dist-selector/fonts'))).mode & 0o777, 0o755)
    assert.ok(!(await readdir(join(appRoot, 'dist-selector'))).some(name => name.endsWith('.test.mjs')))
    assert.equal((await stat(join(appRoot, 'public/favicon.svg'))).mode & 0o777, 0o600)
    assert.equal((await stat(join(appRoot, 'static/styles.css'))).mode & 0o777, 0o600)
  } finally { await rm(temporary, { recursive: true, force: true }) }
})

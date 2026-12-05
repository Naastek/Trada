import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { ESLint } from 'eslint'
import * as ts from 'typescript'

const toolingDirectory = dirname(fileURLToPath(import.meta.url))
const repositoryRoot = resolve(toolingDirectory, '../../..')

interface AppManifestEntry {
  key: string
  technicalKey: string
  runtimeEnabled: boolean
  publicBasePath: string
  apiBasePath: string
  frontend: {
    workspace: string
    packageName: string
    sourceRoots: string[]
  }
  backend: {
    workspace: string
    packageName: string
    sourceRoots: string[]
    devPort: number
    envUrlKey?: string
  }
}

async function importConfig(relativePath: string) {
  return import(pathToFileURL(resolve(repositoryRoot, relativePath)).href)
}

async function loadRuntimeApps(): Promise<AppManifestEntry[]> {
  const manifest = JSON.parse(
    await readFile(resolve(repositoryRoot, 'trada/foundation/shared/src/app-manifest.json'), 'utf8'),
  ) as { apps: AppManifestEntry[] }
  const runtimeApps = manifest.apps.filter((app) => app.runtimeEnabled)
  assert.ok(runtimeApps.length >= 10, `expected at least 10 runtimeEnabled apps in manifest, got ${runtimeApps.length}`)
  return runtimeApps
}

test('all runtimeEnabled React apps load the shared Vite proxy preset dynamically from app-manifest.json', async () => {
  const preset = await importConfig('trada/tooling/config-presets/vite.ts')
  const runtimeTopology = await importConfig('trada/foundation/shared/src/runtimeTopology.ts')
  const runtimeApps = await loadRuntimeApps()

  const passAuthTarget = process.env.PASSAUTH_DEV_SERVER_URL?.trim() || runtimeTopology.defaultViteApiProxyTarget('passauth')
  const folioTarget = process.env.FOLIO_DEV_SERVER_URL?.trim() || runtimeTopology.defaultViteApiProxyTarget('folio')
  const appsWithFolioProxy = new Set(['formdesk', 'stoka', 'richer', 'label'])
  const legacyShortApiRoutes: Record<string, string> = {
    passauth: '/passauth/api',
    formdesk: '/formdesk/api',
    stoka: '/stoka/api',
    seal: '/seal/api',
  }

  for (const app of runtimeApps) {
    const configPath = `${app.frontend.workspace}/vite.config.ts`
    const configModule = await importConfig(configPath)
    const config = configModule.default
    const routes = Object.keys(config.server.proxy)

    const envKey = `${app.key.toUpperCase()}_DEV_SERVER_URL`
    const appTarget = process.env[envKey]?.trim() || runtimeTopology.defaultViteApiProxyTarget(app.key)

    const expectedRoutes: string[] = ['/trada/passauth/api']
    if (app.key === 'passauth') {
      expectedRoutes.push('/passauth/api', '/api')
    } else {
      expectedRoutes.push(app.apiBasePath)
      if (legacyShortApiRoutes[app.key]) expectedRoutes.push(legacyShortApiRoutes[app.key])
      expectedRoutes.push('/api')
      if (appsWithFolioProxy.has(app.key)) expectedRoutes.push('/trada/folio/api')
    }

    assert.deepEqual(routes, expectedRoutes, `${app.key} proxy routes changed`)
    assert.ok(config.server.proxy['/api'], `${app.key} must expose /api proxy`)
    if (app.key === 'richer') {
      assert.equal(config.server.port, 5180, 'Richer must not collide with the PassAuth dev server')
    }

    // Verify canonical passauth proxy rewrite
    const passAuthProxy = config.server.proxy['/trada/passauth/api']
    assert.equal(passAuthProxy.target, passAuthTarget, `${app.key} /trada/passauth/api target mismatch`)
    assert.equal(passAuthProxy.changeOrigin, true)
    assert.equal(passAuthProxy.rewrite('/trada/passauth/api/session'), '/api/session')

    // Verify canonical app API proxy rewrite
    if (app.key !== 'passauth') {
      const appProxy = config.server.proxy[app.apiBasePath]
      assert.equal(appProxy.target, appTarget, `${app.key} ${app.apiBasePath} target mismatch`)
      assert.equal(appProxy.changeOrigin, true)
      assert.equal(appProxy.rewrite(`${app.apiBasePath}/health`), '/api/health')
    }

    if (appsWithFolioProxy.has(app.key)) {
      const folioProxy = config.server.proxy['/trada/folio/api']
      assert.equal(folioProxy.target, folioTarget)
      assert.equal(folioProxy.changeOrigin, true)
      assert.equal(folioProxy.rewrite('/trada/folio/api/source?app=formdesk'), '/api/source?app=formdesk')
    }

    const rootApiProxy = config.server.proxy['/api']
    if (app.key === 'stoka') {
      assert.equal(rootApiProxy, appTarget, 'Stoka must retain its string /api proxy variant')
    } else {
      assert.equal(rootApiProxy.target, appTarget)
      assert.equal(rootApiProxy.changeOrigin, true, `${app.key} /api must retain changeOrigin`)
    }
  }

  assert.equal(typeof preset.createTradaApiProxy, 'function')
  assert.throws(
    () => preset.createTradaApiProxy({
      application: 'platform',
      apiProxyTarget: 'http://platform.invalid',
      passAuthApiProxyTarget: 'http://wrong.invalid',
    }),
    /platform.*passAuthApiProxyTarget/i,
  )
  assert.throws(
    () => preset.createTradaApiProxy({
      application: 'seal',
      apiProxyTarget: 'http://seal.invalid',
    }),
    /seal.*passAuthApiProxyTarget/i,
  )

  const futureAppProxy = preset.createTradaApiProxy({
    application: 'future-reporting',
    apiProxyTarget: 'http://future-reporting.invalid',
    passAuthApiProxyTarget: 'http://passauth.invalid',
  })
  assert.deepEqual(
    Object.keys(futureAppProxy),
    ['/trada/passauth/api', '/trada/future-reporting/api', '/api'],
    'a future app receives canonical routes without inheriting another app legacy route',
  )
  assert.equal(futureAppProxy['/trada/passauth/api'].target, 'http://passauth.invalid')
  assert.equal(futureAppProxy['/trada/passauth/api'].changeOrigin, true)
  assert.equal(futureAppProxy['/trada/future-reporting/api'].target, 'http://future-reporting.invalid')
  assert.equal(futureAppProxy['/trada/future-reporting/api'].changeOrigin, true)
})

test('Vite proxy type contract accepts future apps while rejecting invalid target ownership', () => {
  const fixturePath = resolve(toolingDirectory, 'vite-types.fixture.ts')
  const program = ts.createProgram({
    rootNames: [fixturePath],
    options: {
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      noEmit: true,
      skipLibCheck: true,
      strict: true,
      target: ts.ScriptTarget.ES2022,
    },
  })
  const diagnostics = ts.getPreEmitDiagnostics(program)

  assert.deepEqual(
    diagnostics.map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')),
    [],
  )
})

test('all runtimeEnabled frontend apps and frontend/integrations enforce security, React, and formatting ESLint policy', async () => {
  const preset = await importConfig('trada/tooling/config-presets/eslint.js')
  const runtimeApps = await loadRuntimeApps()

  assert.equal(typeof preset.tradaReactEslintConfig, 'function')

  const mutationProbe = new ESLint({
    cwd: resolve(repositoryRoot, 'frontend/apps/platform'),
    overrideConfigFile: 'eslint.config.js',
  })
  const [javascriptProbe] = await mutationProbe.lintText('missingGlobal()', { filePath: 'preset-probe.js' })
  const [typescriptProbe] = await mutationProbe.lintText(
    'const unusedPresetValue = 1\nexport {}',
    { filePath: 'src/preset-probe.ts' },
  )
  const [securityProbe] = await mutationProbe.lintText(
    [
      'export function bad(x: number, d: Date) {',
      "  eval('1')",
      "  new Function('return 1')()",
      "  localStorage.setItem('passauth_session', 'abc')",
      "  navigator.clipboard.writeText('x')",
      '  const s = d.toLocaleDateString()',
      '  return <div>{x.toFixed(2)}{s}</div>',
      '}',
    ].join('\n'),
    { filePath: 'src/NewProbeComponent.tsx' },
  )
  assert.deepEqual(
    javascriptProbe.messages.map((message) => [message.ruleId, message.severity]),
    [['no-undef', 2]],
    'js recommended must reject an undefined global',
  )
  assert.deepEqual(
    typescriptProbe.messages.map((message) => [message.ruleId, message.severity]),
    [['@typescript-eslint/no-unused-vars', 2]],
    'typescript-eslint recommended must reject an unused variable',
  )
  const securityRuleIds = securityProbe.messages.filter((m) => m.severity === 2).map((m) => m.ruleId)
  assert.ok(securityRuleIds.includes('no-eval'), 'must reject eval()')
  assert.ok(securityRuleIds.includes('no-new-func'), 'must reject new Function()')
  assert.equal(
    securityRuleIds.filter((id) => id === 'no-restricted-syntax').length,
    4,
    `expected 4 restricted-syntax errors (storage token, clipboard, toLocaleDateString, JSX toFixed), got ${JSON.stringify(securityProbe.messages)}`,
  )

  const workspacesToCheck = [
    ...runtimeApps.map((app) => app.frontend.workspace),
    'frontend/integrations',
  ]
  for (const workspace of workspacesToCheck) {
    const eslint = new ESLint({ cwd: resolve(repositoryRoot, workspace), overrideConfigFile: 'eslint.config.js' })
    const config = await eslint.calculateConfigForFile('src/App.tsx')

    assert.ok(config, `${workspace} did not calculate an ESLint config`)
    assert.equal(config.languageOptions.ecmaVersion, 2022, `${workspace} must retain ECMAScript 2022`)
    assert.equal(config.languageOptions.globals?.window, false, `${workspace} is missing browser globals`)
    assert.equal(config.languageOptions.globals?.process, false, `${workspace} is missing Node globals used by tooling`)
    assert.ok(config.plugins['react-hooks'], `${workspace} is missing react-hooks`)
    assert.ok(config.plugins['react-refresh'], `${workspace} is missing react-refresh`)
    assert.equal(config.rules['no-eval'][0], 2, `${workspace} must enforce no-eval`)
    assert.equal(config.rules['no-new-func'][0], 2, `${workspace} must enforce no-new-func`)
    assert.equal(config.rules['no-implied-eval'][0], 2, `${workspace} must enforce no-implied-eval`)
    assert.equal(config.rules['react-hooks/set-state-in-effect'][0], 0)
    assert.equal(config.rules['react-refresh/only-export-components'][0], 1)
    assert.equal(config.rules['@typescript-eslint/no-unused-vars'][0], 2)

    const javascriptConfig = await eslint.calculateConfigForFile('eslint.config.js')
    assert.ok(javascriptConfig, `${workspace} did not calculate a JavaScript ESLint config`)
    assert.equal(javascriptConfig.rules['no-undef'][0], 2)

    for (const ignoredPath of ['dist/probe.js', 'dist-server/probe.js', 'node_modules/probe.js', 'data/probe.js', 'output/probe.js', 'outputs/probe.js', '.playwright-cli/probe.js']) {
      assert.equal(await eslint.isPathIgnored(ignoredPath), true, `${workspace} must ignore ${ignoredPath}`)
    }
  }
})

test('all runtimeEnabled backend apps enforce server ESLint policy and security rules', async () => {
  const preset = await importConfig('trada/tooling/config-presets/eslint.js')
  const runtimeApps = await loadRuntimeApps()

  assert.equal(typeof preset.tradaNodeEslintConfig, 'function')

  for (const app of runtimeApps) {
    const workspace = app.backend.workspace
    const eslint = new ESLint({ cwd: resolve(repositoryRoot, workspace), overrideConfigFile: 'eslint.config.js' })
    const config = await eslint.calculateConfigForFile('server/index.ts')

    assert.ok(config, `${workspace} did not calculate an ESLint config`)
    assert.equal(config.languageOptions.ecmaVersion, 2022, `${workspace} must retain ECMAScript 2022`)
    assert.equal(config.languageOptions.globals?.process, false, `${workspace} is missing Node globals`)
    assert.equal(config.languageOptions.globals?.window, undefined, `${workspace} must not enable browser globals`)
    assert.equal(config.plugins['react-hooks'], undefined, `${workspace} must not load react-hooks`)
    assert.equal(config.plugins['react-refresh'], undefined, `${workspace} must not load react-refresh`)
    assert.equal(config.rules['no-eval'][0], 2, `${workspace} must enforce no-eval`)
    assert.equal(config.rules['no-new-func'][0], 2, `${workspace} must enforce no-new-func`)
    assert.equal(config.rules['no-implied-eval'][0], 2, `${workspace} must enforce no-implied-eval`)
    assert.equal(config.rules['@typescript-eslint/no-unused-vars'][0], 2)

    const javascriptConfig = await eslint.calculateConfigForFile('eslint.config.js')
    assert.ok(javascriptConfig, `${workspace} did not calculate a JavaScript ESLint config`)
    assert.equal(javascriptConfig.rules['no-undef'][0], 2)

    for (const ignoredPath of ['dist/probe.js', 'dist-server/probe.js', 'node_modules/probe.js', 'data/probe.js', 'output/probe.js', 'outputs/probe.js', '.playwright-cli/probe.js']) {
      assert.equal(await eslint.isPathIgnored(ignoredPath), true, `${workspace} must ignore ${ignoredPath}`)
    }
  }
})

test('all runtimeEnabled frontend TypeScript configs retain effective strict browser semantics', async () => {
  const runtimeApps = await loadRuntimeApps()
  for (const relativePath of [
    'trada/tooling/config-presets/tsconfig/react-app.json',
    'trada/tooling/config-presets/tsconfig/node-app.json',
  ]) {
    assert.equal(existsSync(resolve(repositoryRoot, relativePath)), true, `${relativePath} is missing`)
  }

  for (const app of runtimeApps) {
    const relativePath = `${app.frontend.workspace}/tsconfig.app.json`
    const configPath = resolve(repositoryRoot, relativePath)
    const rawConfig = ts.readConfigFile(configPath, ts.sys.readFile)
    assert.equal(rawConfig.error, undefined, `${relativePath} failed to read`)

    const config = ts.parseJsonConfigFileContent(rawConfig.config, ts.sys, dirname(configPath))
    assert.equal(config.errors.length, 0, `${relativePath} failed to resolve`)
    assert.equal(config.options.strict, true, `${relativePath} must remain strict`)
    assert.equal(config.options.moduleResolution, ts.ModuleResolutionKind.Bundler)
    assert.equal(config.options.module, ts.ModuleKind.ESNext)
    assert.equal(config.options.target, ts.ScriptTarget.ES2022)
    assert.equal(config.options.noEmit, true)
    assert.equal(config.options.useDefineForClassFields, true)
    assert.equal(config.options.jsx, ts.JsxEmit.ReactJSX)
    assert.equal(config.options.skipLibCheck, true)
    assert.ok(config.options.lib?.includes('lib.es2022.d.ts'))
    assert.ok(config.options.lib?.includes('lib.dom.d.ts'))
    assert.ok(config.options.lib?.includes('lib.dom.iterable.d.ts'))
  }

  const stokaConfig = JSON.parse(await readFile(resolve(repositoryRoot, 'frontend/apps/stoka/tsconfig.app.json'), 'utf8'))
  assert.equal(stokaConfig.compilerOptions.noUnusedLocals, false)
  assert.equal(stokaConfig.compilerOptions.noUnusedParameters, false)
})

test('all runtimeEnabled backend TypeScript configs retain effective strict Node emit semantics', async () => {
  const runtimeApps = await loadRuntimeApps()
  for (const app of runtimeApps) {
    const relativePath = `${app.backend.workspace}/tsconfig.json`
    const configPath = resolve(repositoryRoot, relativePath)
    const rawConfig = ts.readConfigFile(configPath, ts.sys.readFile)
    assert.equal(rawConfig.error, undefined, `${relativePath} failed to read`)

    const config = ts.parseJsonConfigFileContent(rawConfig.config, ts.sys, dirname(configPath))
    assert.equal(config.errors.length, 0, `${relativePath} failed to resolve`)
    assert.equal(config.options.strict, true, `${relativePath} must remain strict`)
    assert.equal(config.options.moduleResolution, ts.ModuleResolutionKind.Bundler)
    assert.equal(config.options.module, ts.ModuleKind.ESNext)
    assert.equal(config.options.target, ts.ScriptTarget.ES2022)
    assert.equal(config.options.noEmit, false)
    assert.equal(config.options.skipLibCheck, true)
    assert.deepEqual(config.options.types, ['node'])
    assert.ok(config.options.lib?.includes('lib.es2022.d.ts'))
    assert.equal(config.options.lib?.includes('lib.dom.d.ts'), false)
  }
})

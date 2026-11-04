import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { readFile, mkdtemp, mkdir, cp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, resolve, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { ESLint } from 'eslint'
import * as ts from 'typescript'

const toolingDirectory = dirname(fileURLToPath(import.meta.url))
const repositoryRoot = resolve(toolingDirectory, '../../..')

async function importConfig(relativePath: string) {
  return import(pathToFileURL(resolve(repositoryRoot, relativePath)).href)
}

test('root test and architecture verification execute the tooling preset regression', async () => {
  const packageJson = JSON.parse(await readFile(resolve(repositoryRoot, 'package.json'), 'utf8'))

  assert.match(packageJson.scripts['test:tooling'], /node --import tsx --test trada\/tooling\/config-presets\/config-loading\.test\.ts/)
  assert.match(packageJson.scripts['test:tooling'], /node --test trada\/tooling\/scripts\/verify-affected\.test\.mjs/)
  assert.match(packageJson.scripts['test:packages'], /^npm run build:packages && /)
  assert.match(packageJson.scripts['test:delete-auth'], /^npm --workspace \.\/backend\/apps\/platform run build && /)
  assert.equal(packageJson.scripts['test:ops:core'],'npm run build:packages && npm run test:ops:prepared')
  const opsCommands = ['npm run build:packages',...(packageJson.scripts['test:ops:prepared'] as string).replace('npm run test:ops:compiled',packageJson.scripts['test:ops:compiled']).split(' && ')]
  const sharedBuild = 'npm run build:packages'
  const sealBuild = 'npm --workspace ./backend/apps/seal run build:workspace'
  const platformBuild = 'npm --workspace ./backend/apps/platform run build:workspace'
  const boundaryTests = 'node --test trada/tooling/scripts/check-boundaries.test.mjs'
  const deleteAuthTests = 'node trada/tooling/scripts/ops/run-delete-auth-user-tests.mjs'
  assert.deepEqual(opsCommands.slice(0, 2), [sharedBuild, sealBuild])
  for (const command of [sharedBuild, sealBuild, platformBuild, boundaryTests, deleteAuthTests]) {
    assert.equal(opsCommands.filter(candidate => candidate === command).length, 1, `${command} must occur exactly once`)
  }
  assert.ok(opsCommands.indexOf(sealBuild) < opsCommands.indexOf(boundaryTests))
  assert.ok(opsCommands.indexOf(sharedBuild) < opsCommands.indexOf(platformBuild))
  assert.ok(opsCommands.indexOf(platformBuild) < opsCommands.indexOf(deleteAuthTests))
  assert.doesNotMatch(packageJson.scripts['test:ops:prepared'], /npm run test:delete-auth|run build(?:\s|$)|build:packages/)
  assert.equal(packageJson.scripts['test:packages'], 'npm run build:packages && npm run test:packages:prepared')
  assert.match(packageJson.scripts['test:packages:prepared'], /npm run test:tooling/)
  assert.equal(packageJson.scripts['verify:architecture:prepared'], 'npm run test:packages:prepared && node trada/tooling/scripts/verify-architecture.mjs')
  assert.doesNotMatch(packageJson.scripts['test:packages:prepared'], /build:packages/)
  assert.match(packageJson.scripts['verify:architecture'], /npm run test:packages/)
})

test('aggregate verification preserves dependency preparation and full gate coverage', async () => {
  const packageJson = JSON.parse(await readFile(resolve(repositoryRoot, 'package.json'), 'utf8'))
  const scripts = packageJson.scripts as Record<string, string>
  const manifest = JSON.parse(await readFile(resolve(repositoryRoot, 'trada/foundation/shared/src/app-manifest.json'), 'utf8')) as {
    apps: Array<{ frontend: { workspace: string }; backend: { workspace: string } }>
  }

  assert.equal(scripts.build, 'npm run build:packages && npm run check:architecture && npm run build:web:apps && npm run build:api:apps')
  assert.equal(scripts['verify:architecture'], 'npm run test:packages && node trada/tooling/scripts/verify-architecture.mjs')
  assert.match(scripts['test:packages'], /^npm run build:packages && /)
  assert.equal(scripts['build:web'], 'npm run build:packages && npm run build:web:apps')
  assert.equal(scripts['build:api'], 'npm run build:packages && npm run build:api:apps')
  assert.equal(scripts['build:workspaces'], 'npm run build:packages && npm run build:web:apps && npm run build:api:apps')
  assert.doesNotMatch(scripts['build:web:apps'], /build:packages/)
  assert.doesNotMatch(scripts['build:api:apps'], /build:packages/)
  assert.doesNotMatch(scripts['build:web:apps'], /frontend\/apps\/[^ ]+ run build(?:\s|$)/)
  assert.doesNotMatch(scripts['build:api:apps'], /backend\/apps\/[^ ]+ run build(?:\s|$)/)
  for (const [script, layer] of [['build:web:apps', 'frontend'], ['build:api:apps', 'backend']] as const) {
    const commands = scripts[script].split(' && ')
    if (layer === 'frontend') assert.equal(commands.shift(), 'npm --workspace ./trada/design-system run build')
    const expected = manifest.apps.map((app) => `npm --workspace ./${app[layer].workspace} run build:workspace`)
    assert.deepEqual(commands.toSorted(), expected.toSorted(), `${script} must compile every registered workspace exactly once`)
  }

  assert.equal(scripts.test, 'npm run check:file-size && npm run verify:architecture && npm run test:web:prepared && npm run test:api:prepared && npm run test:ops:prepared')
  assert.equal(scripts['test:ops'], 'npm run test:ops:core && npm run test:packages')
  assert.doesNotMatch(scripts['test:ops:core'], /test:packages/)
  assert.deepEqual(scripts['verify:full'].split(' && '), [
    'npm run check:file-size', 'npm run build:packages', 'npm run lint:prepared',
    'npm run verify:architecture:prepared', 'npm run test:web:prepared', 'npm run test:api:prepared',
    'npm run build:web:apps', 'npm run build:api:apps', 'npm run test:ops:compiled',
  ])
})

test('App build wrappers preserve standalone dependency preparation while aggregates compile each workspace only', async () => {
  const manifest = JSON.parse(await readFile(resolve(repositoryRoot, 'trada/foundation/shared/src/app-manifest.json'), 'utf8')) as {
    apps: Array<{ key: string; frontend: { workspace: string }; backend: { workspace: string } }>
  }

  for (const app of manifest.apps) {
    for (const [layer, workspace, expectedWorkspaceBuild] of [
      ['frontend', app.frontend.workspace, 'tsc -b && vite build'],
      ['backend', app.backend.workspace, 'tsc -p tsconfig.json'],
    ] as const) {
      const packageJson = JSON.parse(await readFile(resolve(repositoryRoot, workspace, 'package.json'), 'utf8')) as {
        scripts: Record<string, string>
      }

      assert.match(packageJson.scripts.build, /npm run build:workspace$/, `${app.key} ${layer} standalone build lost dependency preparation`)
      assert.equal(packageJson.scripts['build:workspace'], expectedWorkspaceBuild, `${app.key} ${layer} aggregate build changed`)
      assert.doesNotMatch(packageJson.scripts['build:workspace'], /npm (?:--prefix|--workspace)/, `${app.key} ${layer} aggregate build repeats dependency preparation`)
    }
  }
})

test('active React apps load the shared Vite proxy preset without changing their routes', async () => {
  const preset = await importConfig('trada/tooling/config-presets/vite.ts')

  for (const {
    app,
    configPath,
    expectedRoutes,
    appTarget,
    passAuthTarget,
    rewrites,
  } of [
    {
      app: 'platform',
      configPath: 'frontend/apps/platform/vite.config.ts',
      expectedRoutes: ['/trada/passauth/api', '/passauth/api', '/api'],
      appTarget: process.env.PASSAUTH_DEV_SERVER_URL?.trim() || 'http://127.0.0.1:5176',
      passAuthTarget: null,
      rewrites: [['/trada/passauth/api', '/trada/passauth/api/session', '/api/session'], ['/passauth/api', '/passauth/api/session', '/api/session']],
    },
    {
      app: 'formdesk',
      configPath: 'frontend/apps/formdesk/vite.config.ts',
      expectedRoutes: ['/trada/passauth/api', '/trada/formdesk/api', '/formdesk/api', '/api', '/trada/folio/api'],
      appTarget: process.env.FORMDESK_DEV_SERVER_URL?.trim() || 'http://127.0.0.1:8791',
      passAuthTarget: process.env.PASSAUTH_DEV_SERVER_URL?.trim() || 'http://127.0.0.1:5176',
      rewrites: [['/trada/passauth/api', '/trada/passauth/api/session', '/api/session'], ['/trada/formdesk/api', '/trada/formdesk/api/documents', '/api/documents'], ['/formdesk/api', '/formdesk/api/documents', '/api/documents']],
    },
    {
      app: 'stoka',
      configPath: 'frontend/apps/stoka/vite.config.ts',
      expectedRoutes: ['/trada/passauth/api', '/trada/stoka/api', '/stoka/api', '/api', '/trada/folio/api'],
      appTarget: process.env.STOKA_DEV_SERVER_URL?.trim() || 'http://127.0.0.1:3000',
      passAuthTarget: process.env.PASSAUTH_DEV_SERVER_URL?.trim() || 'http://127.0.0.1:5176',
      rewrites: [['/trada/passauth/api', '/trada/passauth/api/session', '/api/session'], ['/trada/stoka/api', '/trada/stoka/api/inventory', '/api/inventory'], ['/stoka/api', '/stoka/api/inventory', '/api/inventory']],
    },
    {
      app: 'seal',
      configPath: 'frontend/apps/seal/vite.config.ts',
      expectedRoutes: ['/trada/passauth/api', '/trada/seal/api', '/seal/api', '/api'],
      appTarget: process.env.SEAL_DEV_SERVER_URL?.trim() || 'http://127.0.0.1:8792',
      passAuthTarget: process.env.PASSAUTH_DEV_SERVER_URL?.trim() || 'http://127.0.0.1:5176',
      rewrites: [['/trada/passauth/api', '/trada/passauth/api/session', '/api/session'], ['/trada/seal/api', '/trada/seal/api/cases', '/api/cases'], ['/seal/api', '/seal/api/cases', '/api/cases']],
    },
    {
      app: 'expenses',
      configPath: 'frontend/apps/expenses/vite.config.ts',
      expectedRoutes: ['/trada/passauth/api', '/trada/expenses/api', '/api'],
      appTarget: process.env.EXPENSES_DEV_SERVER_URL?.trim() || 'http://127.0.0.1:8794',
      passAuthTarget: process.env.PASSAUTH_DEV_SERVER_URL?.trim() || 'http://127.0.0.1:5176',
      rewrites: [['/trada/passauth/api', '/trada/passauth/api/session', '/api/session'], ['/trada/expenses/api', '/trada/expenses/api/rules', '/api/rules']],
    },
    {
      app: 'richer',
      configPath: 'frontend/apps/richer/vite.config.ts',
      expectedRoutes: ['/trada/passauth/api', '/trada/richer/api', '/api', '/trada/folio/api'],
      appTarget: process.env.RICHER_DEV_SERVER_URL?.trim() || 'http://127.0.0.1:8795',
      passAuthTarget: process.env.PASSAUTH_DEV_SERVER_URL?.trim() || 'http://127.0.0.1:5176',
      rewrites: [['/trada/passauth/api', '/trada/passauth/api/session', '/api/session'], ['/trada/richer/api', '/trada/richer/api/health', '/api/health']],
    },
    {
      app: 'calculator',
      configPath: 'frontend/apps/calculator/vite.config.ts',
      expectedRoutes: ['/trada/passauth/api', '/trada/calculator/api', '/api'],
      appTarget: process.env.CALCULATOR_DEV_SERVER_URL?.trim() || 'http://127.0.0.1:8796',
      passAuthTarget: process.env.PASSAUTH_DEV_SERVER_URL?.trim() || 'http://127.0.0.1:5176',
      rewrites: [['/trada/passauth/api', '/trada/passauth/api/session', '/api/session'], ['/trada/calculator/api', '/trada/calculator/api/bootstrap', '/api/bootstrap']],
    },
  ] as const) {
    const configModule = await importConfig(configPath)
    const config = configModule.default
    const routes = Object.keys(config.server.proxy)

    assert.deepEqual(routes, expectedRoutes, `${app} proxy routes changed`)
    assert.ok(config.server.proxy['/api'])
    if (app === 'richer') {
      assert.equal(config.server.port, 5180, 'Richer must not collide with the PassAuth dev server')
    }

    for (const [proxyRoute, requestPath, expectedPath] of rewrites) {
      const proxy = config.server.proxy[proxyRoute]
      assert.equal(typeof proxy, 'object', `${app} ${proxyRoute} must retain a proxy object`)
      assert.equal(proxy.target, proxyRoute === '/trada/passauth/api' && passAuthTarget ? passAuthTarget : appTarget)
      assert.equal(proxy.changeOrigin, true, `${app} ${proxyRoute} must retain changeOrigin`)
      assert.equal(proxy.rewrite(requestPath), expectedPath, `${app} ${proxyRoute} rewrite changed`)
    }

    if (app === 'formdesk' || app === 'stoka' || app === 'richer') {
      const folioProxy = config.server.proxy['/trada/folio/api']
      assert.equal(folioProxy.target, process.env.FOLIO_DEV_SERVER_URL?.trim() || 'http://127.0.0.1:8797')
      assert.equal(folioProxy.changeOrigin, true)
      assert.equal(folioProxy.rewrite('/trada/folio/api/source?app=formdesk'), '/api/source?app=formdesk')
    }

    const rootApiProxy = config.server.proxy['/api']
    if (app === 'stoka') {
      assert.equal(rootApiProxy, appTarget, 'Stoka must retain its string /api proxy variant')
    } else {
      assert.equal(rootApiProxy.target, appTarget)
      assert.equal(rootApiProxy.changeOrigin, true, `${app} /api must retain changeOrigin`)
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

test('active frontend ESLint configs enforce browser and React policy with shared ignores', async () => {
  const preset = await importConfig('trada/tooling/config-presets/eslint.js')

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

  for (const workspace of [
    'frontend/apps/platform',
    'frontend/apps/formdesk',
    'frontend/apps/seal',
    'frontend/apps/expenses',
    'frontend/apps/richer',
    'frontend/apps/calculator',
  ]) {
    const eslint = new ESLint({ cwd: resolve(repositoryRoot, workspace), overrideConfigFile: 'eslint.config.js' })
    const config = await eslint.calculateConfigForFile('src/App.tsx')

    assert.ok(config, `${workspace} did not calculate an ESLint config`)
    assert.equal(config.languageOptions.ecmaVersion, 2022, `${workspace} must retain ECMAScript 2022`)
    assert.equal(config.languageOptions.globals?.window, false, `${workspace} is missing browser globals`)
    assert.equal(config.languageOptions.globals?.process, false, `${workspace} is missing Node globals used by tooling`)
    assert.ok(config.plugins['react-hooks'], `${workspace} is missing react-hooks`)
    assert.ok(config.plugins['react-refresh'], `${workspace} is missing react-refresh`)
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

test('active backend ESLint configs enforce server globals without React plugins and with ignore parity', async () => {
  const preset = await importConfig('trada/tooling/config-presets/eslint.js')

  assert.equal(typeof preset.tradaNodeEslintConfig, 'function')

  for (const workspace of [
    'backend/apps/platform',
    'backend/apps/formdesk',
    'backend/apps/seal',
    'backend/apps/expenses',
    'backend/apps/richer',
    'backend/apps/calculator',
  ]) {
    const eslint = new ESLint({ cwd: resolve(repositoryRoot, workspace), overrideConfigFile: 'eslint.config.js' })
    const config = await eslint.calculateConfigForFile('server/index.ts')

    assert.ok(config, `${workspace} did not calculate an ESLint config`)
    assert.equal(config.languageOptions.ecmaVersion, 2022, `${workspace} must retain ECMAScript 2022`)
    assert.equal(config.languageOptions.globals?.process, false, `${workspace} is missing Node globals`)
    assert.equal(config.languageOptions.globals?.window, undefined, `${workspace} must not enable browser globals`)
    assert.equal(config.plugins['react-hooks'], undefined, `${workspace} must not load react-hooks`)
    assert.equal(config.plugins['react-refresh'], undefined, `${workspace} must not load react-refresh`)
    assert.equal(config.rules['@typescript-eslint/no-unused-vars'][0], 2)

    const javascriptConfig = await eslint.calculateConfigForFile('eslint.config.js')
    assert.ok(javascriptConfig, `${workspace} did not calculate a JavaScript ESLint config`)
    assert.equal(javascriptConfig.rules['no-undef'][0], 2)

    for (const ignoredPath of ['dist/probe.js', 'dist-server/probe.js', 'node_modules/probe.js', 'data/probe.js', 'output/probe.js', 'outputs/probe.js', '.playwright-cli/probe.js']) {
      assert.equal(await eslint.isPathIgnored(ignoredPath), true, `${workspace} must ignore ${ignoredPath}`)
    }
  }
})

test('active frontend TypeScript configs retain effective strict browser semantics and app variants', async () => {
  for (const relativePath of [
    'trada/tooling/config-presets/tsconfig/react-app.json',
    'trada/tooling/config-presets/tsconfig/node-app.json',
  ]) {
    assert.equal(existsSync(resolve(repositoryRoot, relativePath)), true, `${relativePath} is missing`)
  }

  for (const relativePath of [
    'frontend/apps/platform/tsconfig.app.json',
    'frontend/apps/formdesk/tsconfig.app.json',
    'frontend/apps/stoka/tsconfig.app.json',
    'frontend/apps/seal/tsconfig.app.json',
    'frontend/apps/expenses/tsconfig.app.json',
    'frontend/apps/richer/tsconfig.app.json',
    'frontend/apps/calculator/tsconfig.app.json',
  ]) {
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

test('active backend TypeScript configs retain effective strict Node emit semantics', () => {
  for (const relativePath of [
    'backend/apps/platform/tsconfig.json',
    'backend/apps/formdesk/tsconfig.json',
    'backend/apps/stoka/tsconfig.json',
    'backend/apps/seal/tsconfig.json',
    'backend/apps/expenses/tsconfig.json',
    'backend/apps/richer/tsconfig.json',
    'backend/apps/calculator/tsconfig.json',
  ]) {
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


test('container COPY inputs include the complete executable and typed release preset dependencies', async () => {
  for (const app of ['stoka', 'richer']) {
    const stage = await mkdtemp(join(tmpdir(), `trada-${app}-tooling-copy-`))
    try {
      await writeFile(join(stage, 'package.json'), '{"type":"module"}')
      const dockerfile = await readFile(join(repositoryRoot, 'backend/apps', app, 'Dockerfile'), 'utf8')
      for (const line of dockerfile.split('\n').filter(line => line.startsWith('COPY trada/tooling/'))) {
        const fields = line.split(/\s+/).slice(1)
        const destination = fields.pop()!
        for (const source of fields) {
          const target = resolve(stage, destination, ...(destination.endsWith('/') ? [basename(source)] : []))
          await mkdir(dirname(target), { recursive: true })
          await cp(resolve(repositoryRoot, source), target, { recursive: true })
        }
      }
      const preset = join(stage, 'trada/tooling/config-presets/release.ts')
      const loaded = await import(pathToFileURL(preset).href)
      assert.equal(typeof loaded.createTradaReleasePlugin, 'function')
      const resolution = ts.resolveModuleName('../scripts/ops/public-static-files.mjs', preset,
        { moduleResolution: ts.ModuleResolutionKind.Bundler }, ts.sys)
      assert.ok(resolution.resolvedModule?.resolvedFileName.endsWith('.d.mts'), `${app}: public asset helper type declaration is missing`)
    } finally { await rm(stage, { recursive: true, force: true }) }
  }
})

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, posix, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import ts from 'typescript'
import { JSDOM } from 'jsdom'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const packageRoot = 'trada/design-system/'
const sourceRoot = `${packageRoot}src/`
const layers = new Set(['foundation', 'component', 'pattern', 'integration', 'aggregate'])
const statuses = new Set(['existing-unverified', 'candidate', 'stable', 'compatibility', 'deprecated'])
const sha = (text) => createHash('sha256').update(text).digest('hex')
const inspectionCache = new Map()
const read = (path) => readFileSync(resolve(root, path), 'utf8')
function walk(path) {
  return readdirSync(resolve(root, path), { withFileTypes: true }).flatMap(entry => {
    const child = `${path}/${entry.name}`
    return entry.isDirectory() ? walk(child) : [child]
  })
}
function parse(path, source) {
  return ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, path.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
}
// CSS imports come from the CSSOM, not from text scanning, so comments cannot fabricate edges.
function cssImports(source) {
  const dom = new JSDOM('<!doctype html><style></style>', { url: 'https://example.test/' })
  try {
    const style = dom.window.document.querySelector('style')
    style.textContent = source
    return Array.from(style.sheet.cssRules)
      .filter(rule => rule.type === dom.window.CSSRule.IMPORT_RULE)
      .map(rule => rule.href)
  } finally {
    dom.window.close()
  }
}
function inspect(path, source) {
  const cacheKey = `${path}\0${source}`
  if (inspectionCache.has(cacheKey)) return inspectionCache.get(cacheKey)
  const imports = [], runtimeImports = [], members = new Set(), namedReexports = [], namedImports = [], starExports = [], appDispatch = [], network = [], businessApis = []
  if (path.endsWith('.css')) {
    for (const specifier of cssImports(source)) { imports.push(specifier); runtimeImports.push(specifier) }
    const result = { imports, runtimeImports, members, namedReexports, namedImports, starExports, appDispatch, network, businessApis }; inspectionCache.set(cacheKey, result); return result
  }
  const ast = parse(path, source)
  const stringValue = (node) => ts.isStringLiteralLike(node) ? node.text : null
  function visit(node) {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) {
      const specifier = stringValue(node.moduleSpecifier)
      imports.push(specifier)
      const onlyInlineTypes = ts.isImportDeclaration(node)
        ? node.importClause?.namedBindings && ts.isNamedImports(node.importClause.namedBindings) &&
          !node.importClause.name && node.importClause.namedBindings.elements.length > 0 &&
          node.importClause.namedBindings.elements.every(item => item.isTypeOnly)
        : node.exportClause && ts.isNamedExports(node.exportClause) && node.exportClause.elements.length > 0 &&
          node.exportClause.elements.every(item => item.isTypeOnly)
      if (!(ts.isImportDeclaration(node) && node.importClause?.isTypeOnly) &&
        !(ts.isExportDeclaration(node) && node.isTypeOnly) && !onlyInlineTypes) runtimeImports.push(specifier)
    }
    if (ts.isImportDeclaration(node) && node.importClause?.namedBindings && ts.isNamedImports(node.importClause.namedBindings)) {
      for (const item of node.importClause.namedBindings.elements) if (!node.importClause.isTypeOnly && !item.isTypeOnly) namedImports.push({ from: stringValue(node.moduleSpecifier), name: (item.propertyName ?? item.name).text })
    }
    if (ts.isExportDeclaration(node) && node.moduleSpecifier && node.exportClause && ts.isNamedExports(node.exportClause)) {
      for (const item of node.exportClause.elements) namedReexports.push({ from: stringValue(node.moduleSpecifier), imported: (item.propertyName ?? item.name).text, exported: item.name.text })
    }
    if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) { const specifier = stringValue(node.moduleReference.expression); imports.push(specifier); runtimeImports.push(specifier) }
    if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || ts.isIdentifier(node.expression) && node.expression.text === 'require')) {
      const target = node.arguments[0] && stringValue(node.arguments[0])
      imports.push(target ?? '<computed-import>'); runtimeImports.push(target ?? '<computed-import>')
    }
    const exported = node.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword)
    if (exported && node.name && ts.isIdentifier(node.name)) members.add(node.name.text)
    if (exported && ts.isVariableStatement(node)) for (const declaration of node.declarationList.declarations) if (ts.isIdentifier(declaration.name)) members.add(declaration.name.text)
    if (ts.isExportDeclaration(node) && node.exportClause && ts.isNamedExports(node.exportClause)) for (const item of node.exportClause.elements) members.add(item.name.text)
    if (ts.isExportDeclaration(node) && !node.exportClause && node.moduleSpecifier) starExports.push(stringValue(node.moduleSpecifier))
    if (ts.isExportDeclaration(node) && node.exportClause && ts.isNamespaceExport(node.exportClause)) members.add(node.exportClause.name.text)
    if (ts.isExportAssignment(node)) members.add('default')
    if (ts.isIdentifier(node) && ['fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'sendBeacon'].includes(node.text)) network.push({ name: node.text, offset: node.pos })
    if (ts.isElementAccessExpression(node) && node.argumentExpression && ts.isStringLiteralLike(node.argumentExpression) && ['fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'sendBeacon'].includes(node.argumentExpression.text)) network.push({ name: node.argumentExpression.text, offset: node.pos })
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      const expression = node.expression
      const name = ts.isIdentifier(expression) ? expression.text : ts.isPropertyAccessExpression(expression) ? expression.name.text : ''
      if (['fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'sendBeacon'].includes(name)) network.push({ name, offset: node.pos })
    }
    if (ts.isBinaryExpression(node) && [ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.EqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsToken].includes(node.operatorToken.kind)) {
      for (const [key, value] of [[node.left, node.right], [node.right, node.left]]) {
        const name = ts.isIdentifier(key) ? key.text : ts.isPropertyAccessExpression(key) ? key.name.text : ''
        if (/^(?:appKey|moduleKey|applicationKey)$/.test(name) && ts.isStringLiteralLike(value)) appDispatch.push(value.text)
      }
    }
    if (ts.isStringLiteralLike(node) || ts.isTemplateExpression(node)) {
      const text = ts.isTemplateExpression(node) ? node.getText(ast) : node.text
      if (/(?:\/trada\/[^\s]*\/api|^\/api)(?:\/|\b)/.test(text)) businessApis.push(text)
    }
    ts.forEachChild(node, visit)
  }
  visit(ast)
  const result = { imports: imports.filter(Boolean), runtimeImports: runtimeImports.filter(Boolean), members, namedReexports, namedImports, starExports, appDispatch, network, businessApis }; inspectionCache.set(cacheKey, result); return result
}
function snapshot() {
  const paths = walk(`${sourceRoot.slice(0, -1)}`).filter(path => /\.(?:tsx?|css)$/.test(path))
  return {
    catalog: JSON.parse(read(`${packageRoot}catalog.json`)),
    pkg: JSON.parse(read(`${packageRoot}package.json`)),
    manifest: JSON.parse(read('trada/foundation/shared/src/app-manifest.json')),
    sources: Object.fromEntries(paths.map(path => [path, read(path)])),
    adapterSources: Object.fromEntries(walk('frontend').filter(path => /\.(?:tsx?|css)$/.test(path) && !/\.(?:test|spec)\./.test(path) && !path.includes('/dist/') && (path.includes('/src/') || path.startsWith('frontend/integrations/'))).map(path => [path, read(path)])),
    read,
    exists: (path) => existsSync(resolve(root, path)),
  }
}
function validate(input) {
  const { catalog, pkg, manifest, sources } = input
  const errors = [], add = (rule, detail) => errors.push(`${rule}: ${detail}`)
  const parsed = Object.fromEntries(Object.entries(sources).map(([path, source]) => [path, inspect(path, source)]))
  const moduleFor = path => catalog.modules[path] ?? (path.startsWith(`${sourceRoot}styles/components/`) && path.endsWith('.css') ? catalog.modules[`${sourceRoot}styles/components.css`] : undefined)
  // Product-owned integrations may be the adapter between an App and a public UI entry.
  // Keep them out of the Design System module/network scan below.
  const adapterParsed = Object.fromEntries(Object.entries(input.adapterSources ?? {}).map(([path, source]) => [path, inspect(path, source)]))
  const importGraph = { ...parsed, ...adapterParsed }
  const publicSources = new Map(Object.entries(pkg.exports).map(([entry, value]) => [entry, posix.normalize(packageRoot + (typeof value === 'string' ? value : value.default).replace(/^\.\//, ''))]))
  for (const [entry, target] of Object.entries(pkg.exports)) {
    if (typeof target !== 'string' && (Object.keys(target).some(key => !['types', 'default'].includes(key)) || target.types !== target.default)) add('catalog.export-target', `${entry}: review conditional or divergent type target`)
  }
  const registered = new Map(catalog.entries.map(entry => [entry.entry, entry]))
  if (registered.size !== catalog.entries.length) add('catalog.unique', 'duplicate public entry')
  if (catalog.schemaVersion !== 2) add('catalog.schema', 'unknown schemaVersion')
  for (const key of publicSources.keys()) if (!registered.has(key)) add('catalog.exports', `unregistered ${key}`)
  for (const key of registered.keys()) if (!publicSources.has(key)) add('catalog.exports', `stale ${key}`)
  const runtimeApps = new Map(manifest.apps.filter(app => app.runtimeEnabled).map(app => [app.key, app]))
  const resolveImport = (from, specifier) => {
    if (specifier.startsWith('@trada/ui/')) return publicSources.get(`./${specifier.slice('@trada/ui/'.length)}`)
    if (!specifier.startsWith('.')) return null
    const base = posix.normalize(posix.join(posix.dirname(from), specifier))
    return [base, `${base}.ts`, `${base}.tsx`, `${base}.css`, `${base}/index.ts`, `${base}/index.tsx`].find(path => path in importGraph) ?? base
  }
  function publicMembers(path, seen = new Set()) {
    if (!parsed[path] || seen.has(path)) return new Set()
    seen.add(path)
    const names = new Set(parsed[path].members)
    for (const specifier of parsed[path].starExports) for (const name of publicMembers(resolveImport(path, specifier), seen)) if (name !== 'default') names.add(name)
    return names
  }
  function exportOrigins(path, name, seen = new Set()) {
    const key = `${path}:${name}`
    if (!parsed[path] || seen.has(key)) return new Set()
    seen.add(key)
    const direct = parsed[path].namedReexports.find(item => item.exported === name)
    if (direct) return exportOrigins(resolveImport(path, direct.from), direct.imported, seen)
    if (parsed[path].members.has(name)) return new Set([path])
    const origins = new Set()
    for (const specifier of parsed[path].starExports) for (const origin of exportOrigins(resolveImport(path, specifier), name, seen)) origins.add(origin)
    return origins
  }
  const reaches = (from, target, seen = new Set()) => {
    if (from === target) return true
    if (!importGraph[from] || seen.has(from)) return false
    seen.add(from)
    return importGraph[from].runtimeImports.some(specifier => reaches(resolveImport(from, specifier), target, seen))
  }
  const allowedDependencies = {
    foundation: new Set(['foundation']),
    component: new Set(['foundation', 'component']),
    pattern: new Set(['foundation', 'component', 'pattern']),
    integration: new Set(['foundation', 'component', 'pattern', 'integration']),
    aggregate: layers,
  }
  const declaredPolicy = Object.fromEntries(Object.entries(allowedDependencies).map(([layer, values]) => [layer, [...values]]))
  if (JSON.stringify(catalog.layerPolicy) !== JSON.stringify(declaredPolicy)) add('catalog.layer-policy', 'dependency policy must match reviewed contract')
  for (const [path, detail] of Object.entries(parsed)) {
    const module = moduleFor(path)
    if (!module || !layers.has(module.layer)) { add('graph.module', `unclassified ${path}`); continue }
    if (!module.owner) add('catalog.owner', path)
    if (module.layer !== 'integration' && detail.appDispatch.some(key => runtimeApps.has(key))) add('ui.no-app-dispatch', path)
    const debt = catalog.debts.find(item => item.source === path && item.sourceSha256 === sha(sources[path]))
    if (detail.network.length && !debt?.rules.includes('ui.no-network')) add('ui.no-network', path)
    if (detail.businessApis.length && !debt?.rules.includes('ui.no-business-api')) add('ui.no-business-api', path)
    for (const item of detail.namedReexports) {
      const target = resolveImport(path, item.from)
      if (!target || !exportOrigins(target, item.imported).size) add('graph.reexport', `${path}: ${item.imported} not exported by ${item.from}`)
    }
    for (const specifier of detail.imports) {
      if (specifier === '<computed-import>') { add('graph.computed-import', path); continue }
      const target = resolveImport(path, specifier)
      if (target && !target.startsWith(sourceRoot)) { add('graph.reverse-app', `${path} -> ${specifier}`); continue }
      if (target && !input.exists(target) && !(target in sources)) add('graph.path', `${path} -> ${specifier}`)
      if (target && parsed[target]) {
        const targetLayer = moduleFor(target)?.layer
        if (targetLayer && !allowedDependencies[module.layer].has(targetLayer)) add('graph.direction', `${path} (${module.layer}) -> ${target} (${targetLayer})`)
      }
      if (specifier.startsWith('@trada/shared/')) {
        if (module.layer !== 'integration' || !module.systemImports?.includes(specifier)) add('graph.system-contract', `${path} -> ${specifier}`)
      } else if (!target && !['react', 'react-dom', 'lucide-react'].includes(specifier)) add('graph.external', `${path} -> ${specifier}`)
    }
  }
  for (const [path, module] of Object.entries(catalog.modules)) {
    if (!(path in sources) && !catalog.debts.some(debt => debt.source === path && debt.exitOnSourceRemoval)) add('graph.path', `missing registered module ${path}`)
    for (const consumer of module.consumers ?? []) {
      if (!parsed[consumer.source]?.imports.includes(consumer.import) || resolveImport(consumer.source, consumer.import) !== path) add('graph.consumer', `${consumer.source} no longer consumes ${path}`)
    }
    if (module.publicVia || module.adapters) {
      const facade = publicSources.get(module.publicVia)
      if (!facade || !exportOrigins(facade, module.member).has(path)) add('graph.member-origin', `${module.publicVia} must re-export ${module.member} from ${path}`)
      const consumers = new Set()
      for (const adapter of module.adapters ?? []) {
        const app = runtimeApps.get(adapter.app)
        const ownedSource = app && (adapter.source.startsWith(`${app.frontend.workspace}/`) || (adapter.app === 'folio' && adapter.source.startsWith('frontend/integrations/folioCatalog/')))
        if (!ownedSource || !input.exists(adapter.source)) { add('graph.member-adapter', `${path}: missing ${adapter.app}`); continue }
        const detail = inspect(adapter.source, input.read(adapter.source))
        if (!detail.namedImports.some(item => item.from === adapter.import && item.name === module.member) || !exportOrigins(resolveImport(adapter.source, adapter.import), module.member).has(path)) add('graph.member-adapter', `${adapter.source}: cannot import ${module.member} through ${adapter.import}`)
        consumers.add(adapter.app)
      }
      if (consumers.size < 2) add('graph.member-adapter', `${path}: two independent Apps required`)
    }
    if (module.systemImports?.some(specifier => !parsed[path]?.imports.includes(specifier))) add('graph.system-contract', `stale system import ${path}`)
  }
  for (const debt of catalog.debts) {
    if (!debt.id || !debt.owner || !debt.reason || !debt.exitCondition || !debt.sourceSha256) add('catalog.debt', 'unowned or unbounded debt')
    if (debt.source in sources && sha(sources[debt.source]) !== debt.sourceSha256) add('catalog.debt', `source changed; review or remove ${debt.id}`)
  }
  for (const entry of catalog.entries) {
    const path = publicSources.get(entry.entry)
    if (!path || !(path in sources)) { add('catalog.path', `${entry.entry}: ${path}`); continue }
    if (path !== entry.source) add('catalog.path', `export target changed ${entry.entry}`)
    if (!layers.has(entry.layer) || !statuses.has(entry.lifecycle) || !entry.owner || !entry.invariant || !entry.excludes.length) add('catalog.schema', entry.entry)
    const actual = publicMembers(path)
    const memberNames = entry.members.flatMap(group => group.names)
    if (new Set(memberNames).size !== memberNames.length || memberNames.length !== actual.size || memberNames.some(name => !actual.has(name))) add('catalog.members', entry.entry)
    if (entry.members.some(group => !layers.has(group.layer))) add('catalog.members', `unknown member layer ${entry.entry}`)
    const apps = new Set()
    for (const adapter of entry.adapters) {
      const app = runtimeApps.get(adapter.app)
      const ownedSource = app && (adapter.source.startsWith(`${app.frontend.workspace}/`) || (adapter.app === 'folio' && adapter.source.startsWith('frontend/integrations/folioCatalog/')))
      if (!ownedSource) { add('catalog.adapter', `${entry.entry}: ${adapter.app}`); continue }
      apps.add(adapter.app)
      if (!input.exists(adapter.source)) { add('catalog.adapter', `missing ${adapter.source}`); continue }
      const imports = inspect(adapter.source, input.read(adapter.source)).imports
      if (!imports.includes(adapter.import)) add('catalog.adapter', `${adapter.source} does not import ${adapter.import}`)
      const importedPath = resolveImport(adapter.source, adapter.import)
      if (!importedPath || !reaches(importedPath, path)) add('catalog.adapter', `${adapter.source} cannot reach ${entry.entry}`)
    }
    if (entry.requiresTwoAdapters && apps.size < 2) add('catalog.adapter', `two independent Apps required: ${entry.entry}`)
    if (entry.integrationAdapter) {
      const adapter = entry.integrationAdapter
      const detail = adapterParsed[adapter.source]
      if (!detail || !detail.runtimeImports.includes(adapter.import) ||
        !detail.namedImports.some(item => item.from === adapter.import && item.name === adapter.member) ||
        !entry.members.some(group => group.names.includes(adapter.member))) {
        add('catalog.adapter', `${entry.entry}: integration adapter must import a public runtime member`)
      }
    }
    if (!entry.evidence.every(evidence => input.exists(evidence.path))) add('catalog.evidence', `missing evidence path ${entry.entry}`)
    if (entry.lifecycle === 'stable') {
      // A catalog flag is not proof: stable needs reviewable behavior and browser artifacts.
      for (const kind of ['behavior', 'browser']) {
        const evidence = entry.evidence.find(item => item.kind === kind && item.revision && item.artifactSha256)
        if (!evidence || !input.exists(evidence.path) || sha(input.read(evidence.path)) !== evidence.artifactSha256) add('catalog.stability', `${entry.entry} lacks ${kind} artifact`)
      }
    }
  }
  for (const [path, source] of Object.entries(input.adapterSources ?? {})) {
    for (const specifier of inspect(path, source).imports) {
      if (specifier.startsWith('@trada/ui/') && !publicSources.has(`./${specifier.slice('@trada/ui/'.length)}`)) add('adapter.public-entry', `${path} -> ${specifier}`)
      if (specifier.startsWith('.') && posix.normalize(posix.join(posix.dirname(path), specifier)).startsWith(sourceRoot)) add('adapter.private-import', `${path} -> ${specifier}`)
    }
  }
  const registeredApps = new Set(catalog.appBaselines.map(item => item.app))
  if (registeredApps.size !== runtimeApps.size || [...runtimeApps.keys()].some(app => !registeredApps.has(app))) add('catalog.apps', 'runtime App coverage drift')
  for (const app of catalog.appBaselines) {
    if (!app.owner || !app.entry || !input.exists(app.entry) || !app.urlState.length || !app.unknowns.length) add('catalog.apps', `incomplete ${app.app}`)
  }
  return errors
}

const current = snapshot()
test('architecture catalog covers real exports, members, paths, adapters and import boundaries', () => {
  assert.deepEqual(validate(current), [])
})
function changed(mutator) {
  const fixture = { ...current, catalog: structuredClone(current.catalog), pkg: structuredClone(current.pkg), sources: { ...current.sources }, adapterSources: { ...current.adapterSources } }
  mutator(fixture)
  return validate(fixture)
}
const has = (errors, rule) => assert.ok(errors.some(error => error.startsWith(`${rule}:`)), errors.join('\n'))
test('failure fixtures catch export drift, missing paths, members and invented consumers', () => {
  has(changed(input => { input.pkg.exports['./unregistered'] = './src/controls.tsx' }), 'catalog.exports')
  has(changed(input => { input.catalog.entries[0].source = 'missing.ts' }), 'catalog.path')
  has(changed(input => { input.pkg.exports['./controls'].types = './src/not-real.ts' }), 'catalog.export-target')
  has(changed(input => { input.sources[`${sourceRoot}controls.tsx`] += "\nimport x from './missing-module'" }), 'graph.path')
  has(changed(input => { input.catalog.entries[0].members[0].names.push('InventedMember') }), 'catalog.members')
  has(changed(input => { input.sources[`${sourceRoot}controls.tsx`] += "\nexport * from './table'" }), 'catalog.members')
  has(changed(input => { input.catalog.entries[0].adapters[0].import = '@trada/ui/not-real' }), 'catalog.adapter')
})
test('product-owned theme integration must actually reach the public UI entry', () => {
  has(changed(input => {
    const path = 'frontend/integrations/themePreference/index.tsx'
    input.adapterSources[path] = input.adapterSources[path].replace(
      "import { ThemeProvider } from '@trada/ui/theme'",
      "// import { ThemeProvider } from '@trada/ui/theme'",
    )
  }), 'catalog.adapter')
  has(changed(input => {
    const path = 'frontend/integrations/themePreference/index.tsx'
    input.adapterSources[path] = input.adapterSources[path].replace(
      "import { ThemeProvider } from '@trada/ui/theme'",
      "import { type ThemeProvider } from '@trada/ui/theme'",
    )
  }), 'catalog.adapter')
})
test('failure fixtures reject reverse dependencies in static, dynamic, require and re-export syntax', () => {
  for (const source of [
    "import x from '../../../frontend/apps/folio/src/api'",
    "export { x } from '../../../backend/apps/richer/server/api'",
    "const x = import('../../../frontend/apps/richer/src/api')",
    "const x = require('../../../frontend/integrations/feishuIdentity/index')",
  ]) has(changed(input => { input.sources[`${sourceRoot}controls.tsx`] += `\n${source}` }), 'graph.reverse-app')
})
test('failure fixtures reject API calls and business API strings even inside integration', () => {
  for (const api of ['window.fetch(endpoint)', 'const request = fetch; request(endpoint)', "globalThis['fetch'](endpoint)"]) has(changed(input => { input.sources[`${sourceRoot}controls.tsx`] += `\n${api}` }), 'ui.no-network')
  has(changed(input => { input.sources[`${sourceRoot}shell.tsx`] += '\nconst endpoint = `/trada/richer/api/contracts`' }), 'ui.no-business-api')
  has(changed(input => { input.sources[`${sourceRoot}form.tsx`] += "\nimport { x } from '@trada/richer-domain'" }), 'graph.external')
})
test('failure fixtures reject private and undeclared public entry imports in App adapters', () => {
  has(changed(input => { input.adapterSources['frontend/apps/folio/src/invalid.ts'] = "import x from '../../../../trada/design-system/src/controls'" }), 'adapter.private-import')
  has(changed(input => { input.adapterSources['frontend/apps/folio/src/invalid.ts'] = "import x from '@trada/ui/src/controls'" }), 'adapter.public-entry')
})
test('failure fixtures enforce dependency direction and scoped system contracts', () => {
  has(changed(input => { input.sources[`${sourceRoot}controls.tsx`] += "\nimport { AppShell } from './shell'" }), 'graph.direction')
  has(changed(input => { input.sources[`${sourceRoot}controls.tsx`] += "\nimport { getTradaApp } from '@trada/shared/appManifest'" }), 'graph.system-contract')
  has(changed(input => { input.sources[`${sourceRoot}shell.tsx`] += "\nimport { x } from '@trada/shared/moduleAccess'" }), 'graph.system-contract')
})
test('failure fixtures reject fabricated stability and runtime App coverage', () => {
  has(changed(input => { input.catalog.entries[0].lifecycle = 'stable'; input.catalog.entries[0].evidence.push({ kind: 'browser', path: `${packageRoot}catalog.json`, status: 'pass' }) }), 'catalog.stability')
  has(changed(input => { input.catalog.appBaselines.pop() }), 'catalog.apps')
})
test('comments and ordinary prose cannot create fake dependency or API edges', () => {
  const baseline = validate(current)
  assert.deepEqual(changed(input => { input.sources[`${sourceRoot}controls.tsx`] += '\n// import fake from "../../../frontend/apps/folio/api"; fetch("/trada/richer/api/x")\nconst prose = "fetch is caller-owned"' }), baseline)
})

test('SearchField stays reachable through form re-export with real Folio and Richer consumers', () => {
  const field = `${sourceRoot}searchField.tsx`
  assert.equal(current.catalog.modules[field].layer, 'component')
  assert.equal(current.catalog.modules[`${sourceRoot}styles/searchField.css`].layer, 'component')
  assert.deepEqual(current.catalog.modules[field].adapters.map(adapter => adapter.app).sort(), ['folio', 'richer'])
  assert.equal(current.pkg.exports['./searchField'], undefined, 'extraction preserves the public form facade')
  assert.deepEqual(changed(input => {
    input.sources[`${sourceRoot}form.tsx`] += "\nexport { SearchField as SearchFieldAlias } from './searchField'"
    input.catalog.entries.find(entry => entry.entry === './form').members[0].names.push('SearchFieldAlias')
  }), [], 'named aliases resolve to the real member rather than a string-only export declaration')
})
test('failure fixtures reject broken re-export symbols, definition origin and detached search styles', () => {
  has(changed(input => { input.sources[`${sourceRoot}form.tsx`] = input.sources[`${sourceRoot}form.tsx`].replace("export { SearchField } from './searchField'", "export { MissingSearch as SearchField } from './searchField'") }), 'graph.reexport')
  has(changed(input => { input.sources[`${sourceRoot}searchField.tsx`] = input.sources[`${sourceRoot}searchField.tsx`].replace('export function SearchField(', 'export function DifferentSearchField(') }), 'graph.member-origin')
  has(changed(input => { input.sources[`${sourceRoot}styles/components.css`] = input.sources[`${sourceRoot}styles/components.css`].replace("@import './searchField.css';", '') }), 'graph.consumer')
  has(changed(input => { input.catalog.modules[`${sourceRoot}searchField.tsx`].adapters[0].import = '@trada/ui/controls' }), 'graph.member-adapter')
})

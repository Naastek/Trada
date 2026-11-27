import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import test from 'node:test'
import { tsImport } from 'tsx/esm/api'
import { JSDOM } from 'jsdom'
import ts from 'typescript'

const repoRoot = new URL('../../../', import.meta.url)
const appManifest = JSON.parse(readFileSync(new URL('trada/foundation/shared/src/app-manifest.json', repoRoot), 'utf8'))
const runtimeEnabledApps = appManifest.apps.filter(app => app.runtimeEnabled)
const { TRADA_APP_SWITCH_OPTIONS } = await tsImport('../src/appSwitch.ts', import.meta.url)
const appSwitchOptions = new Map(TRADA_APP_SWITCH_OPTIONS.map(option => [option.key, option]))
function nodes(text, predicate) {
  const ast = ts.createSourceFile('source.tsx', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const result = []
  function visit(node) { if (predicate(node)) result.push(node); ts.forEachChild(node, visit) }
  visit(ast); return result
}
function jsx(text, name) { return nodes(text, n => (ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) && n.tagName.getText() === name) }
function attr(node, name) { return node.attributes.properties.find(n => ts.isJsxAttribute(n) && n.name.getText() === name)?.initializer }
function contains(node, predicate) { let found = false; function visit(n) { if (predicate(n)) found = true; ts.forEachChild(n, visit) }; if (node) visit(node); return found }
function sources(app) {
  const pending = [new URL(`${app.frontend.workspace}/src/`, repoRoot)], result = []
  if (app.key === 'folio') pending.push(new URL('frontend/integrations/folioCatalog/', repoRoot))
  while (pending.length) {
    const directory = pending.pop()
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const url = new URL(entry.name + (entry.isDirectory() ? '/' : ''), directory)
      if (entry.isDirectory()) pending.push(url)
      else if (/\.(?:ts|tsx)$/.test(entry.name) && !/\.test\./.test(entry.name)) result.push(readFileSync(url, 'utf8'))
    }
  }
  return result
}
function hasCall(text, name) { return nodes(text, n => ts.isCallExpression(n) && (ts.isIdentifier(n.expression) ? n.expression.text === name : ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === name)).length > 0 }
function index(app) { return new JSDOM(readFileSync(new URL(`${app.frontend.workspace}/index.html`, repoRoot), 'utf8')).window.document }

test('every Trada app entrypoint declares an icon without relying on /favicon.ico', () => {
  for (const app of runtimeEnabledApps) {
    const icons = [...index(app).querySelectorAll('link[rel~="icon"]')]
    assert.ok(icons.length, `${app.key} must declare its app icon`)
    assert.ok(icons.every(icon => !['favicon.ico', '/favicon.ico'].includes(icon.getAttribute('href'))))
  }
})

test('runtime-enabled app icons use the inspectable shared browser-identity asset contract', () => {
  const tradaFavicon = readFileSync(new URL('frontend/apps/platform/public/assets/trada-favicon.svg', repoRoot), 'utf8')
  const iconSources = new Set([tradaFavicon])
  for (const app of runtimeEnabledApps) {
    const doc = index(app), option = appSwitchOptions.get(app.key)
    const icon = doc.querySelector('link[rel~="icon"]')
    assert.equal(icon.getAttribute('type'), 'image/svg+xml')
    assert.equal(icon.getAttribute('href'), './assets/favicon.svg')
    const iconUrl = new URL(`${app.frontend.workspace}/public/assets/favicon.svg`, repoRoot)
    assert.ok(existsSync(iconUrl)); assert.ok(option)
    assert.equal(doc.title, `${option.label}｜${option.description}`)
    const iconSource = readFileSync(iconUrl, 'utf8')
    const svg = new JSDOM(iconSource, { contentType: 'image/svg+xml' }).window.document
    assert.equal(svg.documentElement.getAttribute('viewBox'), '0 0 32 32')
    const tile = svg.querySelector('rect[rx="7"]')
    assert.ok(tile && tile.getAttribute('fill'), `${app.key} favicon must have a rounded 7px tile`)
    assert.ok(svg.querySelector('[fill="#f7f7ef"], [stroke="#f7f7ef"]'), `${app.key} favicon must use warm-paper primary ink`)
    assert.equal(svg.querySelector('text'), null, `${app.key} favicon must not depend on a browser font`)
    iconSources.add(iconSource)
  }
  assert.equal(iconSources.size, runtimeEnabledApps.length + 1, 'Trada master and every runtime-enabled App need distinct glyphs')
})

test('every runtime-enabled App entry shell exposes its independent PWA manifest, icons, theme-color and service worker loader', () => {
  for (const app of runtimeEnabledApps) {
    const doc = index(app), option = appSwitchOptions.get(app.key)
    assert.equal(doc.querySelector('link[rel="manifest"]')?.getAttribute('href'), './assets/manifest.json', `${app.key} manifest link`)
    assert.equal(doc.querySelector('link[rel="apple-touch-icon"]')?.getAttribute('href'), './assets/install-192.png', `${app.key} apple-touch-icon`)
    assert.equal(doc.querySelector('meta[name="apple-mobile-web-app-title"]')?.getAttribute('content'), option.label, `${app.key} apple-mobile-web-app-title`)
    assert.equal(doc.querySelector('meta[name="theme-color"]')?.getAttribute('content'), '#15241f', `${app.key} default theme-color`)
    const loader = doc.querySelector('script[src="/trada/install.js"]')
    assert.ok(loader, `${app.key} install.js loader`)
    assert.equal(loader.getAttribute('type'), 'module', `${app.key} install.js must load as module`)
    const manifestUrl = new URL(`${app.frontend.workspace}/public/assets/manifest.json`, repoRoot)
    const icon192Url = new URL(`${app.frontend.workspace}/public/assets/install-192.png`, repoRoot)
    const icon512Url = new URL(`${app.frontend.workspace}/public/assets/install-512.png`, repoRoot)
    assert.ok(existsSync(manifestUrl), `${app.key} manifest.json must exist`)
    assert.ok(existsSync(icon192Url), `${app.key} install-192.png must exist`)
    assert.ok(existsSync(icon512Url), `${app.key} install-512.png must exist`)
    const pwaManifest = JSON.parse(readFileSync(manifestUrl, 'utf8'))
    assert.equal(pwaManifest.id, app.publicBasePath)
    assert.equal(pwaManifest.start_url, app.publicBasePath)
    assert.equal(pwaManifest.scope, app.publicBasePath)
    assert.equal(pwaManifest.short_name, option.label)
    const purposes = new Set((pwaManifest.icons ?? []).map(icon => icon.purpose))
    assert.ok(purposes.has('any') && purposes.has('maskable'), `${app.key} manifest must declare any and maskable icons`)
  }
})

test('every runtime-enabled App derives its AppShell brand from the shared manifest helper', () => {
  for (const app of runtimeEnabledApps) {
    const implementation = readFileSync(new URL(`${app.frontend.workspace}/src/App.tsx`, repoRoot), 'utf8')
    const brandCalls = nodes(implementation, n => ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'appBrandFor' && ts.isStringLiteral(n.arguments[0]) && n.arguments[0].text === app.key)
    assert.ok(brandCalls.length > 0, `${app.key} must derive its brand via appBrandFor('${app.key}')`)
    const shellNodes = jsx(implementation, 'AppShell')
    assert.ok(shellNodes.length > 0, `${app.key} must render AppShell`)
    assert.ok(
      shellNodes.some(n => {
        const brandAttr = attr(n, 'brand')
        return brandAttr && !contains(brandAttr, x => ts.isObjectLiteralExpression(x))
      }),
      `${app.key} must pass the manifest-derived brand to AppShell instead of an inline object literal`,
    )
  }
})

test('every runtime-enabled App shows the shared app sub-version in the desktop sidebar', () => {
  for (const app of runtimeEnabledApps) {
    const files = sources(app)
    assert.ok(files.some(text => nodes(text, n => ts.isImportDeclaration(n) && n.moduleSpecifier.text === '@trada/shared/releaseVersions').length), `${app.key} release import`)
    const matches = files.flatMap(text => nodes(text, n => ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'getAppReleaseVersion' && ts.isStringLiteral(n.arguments[0]) && n.arguments[0].text === app.key))
    assert.ok(matches.length, `${app.key} release version`)
    assert.ok(files.some(text => jsx(text, 'AppShell').some(n => contains(attr(n, 'version'), x => ts.isCallExpression(x) && ts.isIdentifier(x.expression) && x.expression.text === 'getAppReleaseVersion'))), `${app.key} must pass version to AppShell`)
  }
})

test('every runtime-enabled App enforces the shared session lifecycle contract', () => {
  const sharedPassAuthSession = readFileSync(new URL('frontend/integrations/passAuthSession.ts', repoRoot), 'utf8')
  assert.ok(sharedPassAuthSession.includes('/auth/logout'), 'shared passAuthSession must call /auth/logout')
  for (const app of runtimeEnabledApps) {
    const files = sources(app)
    assert.ok(files.some(text => jsx(text, 'SessionExpiredDialog').length), `${app.key} session gate`)
    assert.ok(files.some(text => hasCall(text, 'useSessionGuard') || hasCall(text, 'useIdleSessionGuard')), `${app.key} session guard`)
    assert.ok(files.some(text => hasCall(text, 'notifySessionRevoked')), `${app.key} logout broadcast`)
    assert.ok(
      files.some(text =>
        nodes(text, n => (ts.isStringLiteral(n) || ts.isTemplateTail(n) || ts.isNoSubstitutionTemplateLiteral(n)) && n.text.includes('auth/logout')).length > 0 ||
        hasCall(text, 'revokePassAuthSession') ||
        hasCall(text, 'sharedRevokePassAuthSession')
      ),
      `${app.key} revoke endpoint`,
    )
  }
})

test('every runtime-enabled App implements and tests refresh-safe URL navigation', () => {
  for (const app of runtimeEnabledApps) {
    const root = new URL(`${app.frontend.workspace}/src/`, repoRoot)
    const implementation = readFileSync(new URL('App.tsx', root), 'utf8')
    const tests = readFileSync(new URL('App.test.tsx', root), 'utf8')
    const property = (text, names) => nodes(text, n => ts.isPropertyAccessExpression(n) && names.includes(n.getText())).length > 0
    assert.ok(property(implementation, ['window.location.search', 'window.location.hash']) || hasCall(implementation, 'readAllowedSearchParam') || hasCall(implementation, 'readStoredActiveView'), `${app.key} reads navigation`)
    assert.ok(hasCall(implementation, 'replaceState') || hasCall(implementation, 'replaceSearchParams') || nodes(implementation, n => ts.isBinaryExpression(n) && n.left.getText() === 'window.location.hash' && n.operatorToken.kind === ts.SyntaxKind.EqualsToken).length, `${app.key} writes navigation`)
    const titles = nodes(tests, n => ts.isCallExpression(n) && ts.isIdentifier(n.expression) && ['it', 'test'].includes(n.expression.text) && ts.isStringLiteral(n.arguments[0])).map(n => n.arguments[0].text)
    assert.ok(titles.some(title => title.includes('keeps the current page selected when the app reloads') || title.includes('opens the module named by the URL hash') || (title.includes('restores') && title.includes('URL')) || title.includes('keeps the current navigation value in the URL')), `${app.key} names refresh regression`)
    assert.ok(hasCall(tests, 'replaceState'), `${app.key} arranges refresh URL`)
    assert.ok(property(tests, ['window.location.search', 'window.location.hash']), `${app.key} checks refresh URL`)
    assert.ok(nodes(tests, n => ts.isStringLiteral(n) && ['aria-current', 'aria-selected'].includes(n.text)).length || ['findByRole', 'getByRole', 'findByText', 'getByText', 'toHaveClass'].some(name => hasCall(tests, name)), `${app.key} checks selected page`)
  }
})

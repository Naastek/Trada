import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import test from 'node:test'
import { tsImport } from 'tsx/esm/api'

const repoRoot = new URL('../../../', import.meta.url)
const appManifest = JSON.parse(readFileSync(new URL('trada/foundation/shared/src/app-manifest.json', repoRoot), 'utf8'))
const designSystem = readFileSync(new URL('trada/docs/ui/trada-ui-design-system.md', repoRoot), 'utf8')
const runtimeEnabledApps = appManifest.apps.filter((app) => app.runtimeEnabled)
const appIndexes = new Map(runtimeEnabledApps.map((app) => [
  app.key,
  readFileSync(new URL(`${app.frontend.workspace}/index.html`, repoRoot), 'utf8'),
]))
const { TRADA_APP_SWITCH_OPTIONS } = await tsImport('../src/appSwitch.ts', import.meta.url)
const appSwitchOptions = new Map(TRADA_APP_SWITCH_OPTIONS.map((option) => [option.key, option]))

function readFrontendSource(app) {
  const sourceRoot = new URL(`${app.frontend.workspace}/src/`, repoRoot)
  const pending = [sourceRoot]
  let source = ''

  while (pending.length) {
    const directory = pending.pop()
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const url = new URL(entry.name, directory)
      if (entry.isDirectory()) pending.push(new URL(`${entry.name}/`, directory))
      else if (/\.(?:ts|tsx)$/.test(entry.name) && !/\.test\./.test(entry.name)) source += `\n${readFileSync(url, 'utf8')}`
    }
  }

  return source
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

test('every Trada app entrypoint declares an icon without relying on /favicon.ico', () => {
  assert.equal(appIndexes.size, runtimeEnabledApps.length)

  for (const app of runtimeEnabledApps) {
    const source = appIndexes.get(app.key)
    assert.match(source, /<link\s+rel="icon"(?:\s|>)[^>]*>/, `${app.key} must declare its app icon`)
    assert.doesNotMatch(source, /href=["']\/?favicon\.ico["']/, `${app.key} must not rely on an implicit favicon`)
  }
})

test('runtime-enabled app icons use the inspectable shared browser-identity asset contract', () => {
  const iconSources = new Set()

  for (const app of runtimeEnabledApps) {
    const source = appIndexes.get(app.key)
    const option = appSwitchOptions.get(app.key)
    const iconUrl = new URL(`${app.frontend.workspace}/public/assets/favicon.svg`, repoRoot)
    assert.match(
      source,
      /<link\s+rel="icon"\s+type="image\/svg\+xml"\s+href="\.\/assets\/favicon\.svg"\s*\/?>/,
      `${app.key} must use its routed public/assets/favicon.svg browser identity asset`,
    )
    assert.equal(
      existsSync(iconUrl),
      true,
      `${app.key} must provide public/assets/favicon.svg`,
    )
    assert.ok(option, `${app.key} must have shared App switch presentation metadata`)
    assert.match(
      source,
      new RegExp(`<title>${escapeRegExp(option.label)} · ${escapeRegExp(option.description)}<\\/title>`),
    )

    const iconSource = readFileSync(iconUrl, 'utf8')
    assert.match(iconSource, /viewBox="0 0 32 32"/)
    assert.match(iconSource, /<rect\b[^>]*rx="7"[^>]*fill="#15241f"/)
    assert.match(iconSource, /(?:fill|stroke)="#f1f5ec"/)
    assert.doesNotMatch(iconSource, /<text\b/, `${app.key} favicon must not depend on a browser font`)
    iconSources.add(iconSource)
  }

  assert.equal(iconSources.size, runtimeEnabledApps.length, 'every runtime-enabled App needs a distinct glyph')
})

test('the normative design system defines manifest-driven browser identity governance', () => {
  assert.match(designSystem, /### 浏览器标签与应用标识（硬规则）/)
  assert.match(designSystem, /runtimeEnabled/)
  assert.match(designSystem, /trada\/foundation\/shared\/src\/app-manifest\.json/)
  assert.match(designSystem, /禁止手写固定数量的应用数组/)
  assert.match(designSystem, /trada\/design-system\/test\/app-entrypoints\.test\.mjs/)
  assert.match(designSystem, /子版本号/)
  assert.match(designSystem, /@trada\/shared\/releaseVersions/)
})

test('every runtime-enabled App shows the shared app sub-version in the desktop sidebar', () => {
  for (const app of runtimeEnabledApps) {
    const source = readFrontendSource(app)
    assert.match(
      source,
      /from ['"]@trada\/shared\/releaseVersions['"]/,
      `${app.key} must read its release version from the shared semver source`,
    )
    assert.match(
      source,
      new RegExp(`getAppReleaseVersion\\(['"]${escapeRegExp(app.key)}['"]\\)`),
      `${app.key} must pass getAppReleaseVersion('${app.key}') into the shared sidebar version chrome`,
    )
    if (app.key === 'passauth') {
      assert.match(source, /SidebarReleaseVersion/, `${app.key} must render the shared sidebar version component`)
      assert.match(source, /sidebar-switch-cluster/, `${app.key} must place the app sub-version above the software switch`)
      assert.doesNotMatch(source, /className="sidebar-version"/, `${app.key} must not hand-write sidebar version markup`)
    } else {
      assert.match(source, /version=\{getAppReleaseVersion\(/, `${app.key} must pass version into AppShell`)
    }
  }
})

test('every runtime-enabled App enforces the shared session lifecycle contract', () => {
  for (const app of runtimeEnabledApps) {
    const source = readFrontendSource(app)
    assert.match(source, /SessionExpiredDialog/, `${app.key} must render the non-dismissible expired-session gate`)
    assert.match(source, /use(?:Idle)?SessionGuard/, `${app.key} must enable idle and 401 session guarding`)
    assert.match(source, /notifySessionRevoked/, `${app.key} must broadcast successful logout to every tab`)
    assert.match(source, /auth\/logout/, `${app.key} must revoke PassAuth before leaving the workspace`)
  }
})

test('every runtime-enabled App implements and tests refresh-safe URL navigation', () => {
  for (const app of runtimeEnabledApps) {
    const sourceRoot = new URL(`${app.frontend.workspace}/src/`, repoRoot)
    const implementation = readFileSync(new URL('App.tsx', sourceRoot), 'utf8')
    const tests = readFileSync(new URL('App.test.tsx', sourceRoot), 'utf8')

    assert.match(implementation, /(?:window\.location\.(?:search|hash)|readAllowedSearchParam|readStoredActiveView)/, `${app.key} App entry must read its navigation position from the URL`)
    assert.match(implementation, /(?:history\.replaceState|replaceSearchParams|window\.location\.hash\s*=)/, `${app.key} must write its navigation position to the URL`)
    assert.match(tests, /(?:keeps the current page selected when the app reloads|opens the module named by the URL hash|restores[^'"\n]*URL|keeps the current navigation value in the URL)/, `${app.key} App test must name an explicit refresh-navigation regression`)
    assert.match(tests, /window\.history\.replaceState/, `${app.key} must arrange a refresh URL in a regression test`)
    assert.match(tests, /window\.location\.(?:search|hash)/, `${app.key} must assert the normalized refresh URL`)
    assert.match(tests, /(?:aria-current|aria-selected|findByRole|getByRole|findByText|getByText|toHaveClass)/, `${app.key} must assert the real selected page, tab, record, or drilldown`)
  }
})

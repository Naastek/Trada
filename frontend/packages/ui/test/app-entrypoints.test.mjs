import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import test from 'node:test'
import { tsImport } from 'tsx/esm/api'

const repoRoot = new URL('../../../../', import.meta.url)
const appManifest = JSON.parse(readFileSync(new URL('packages/shared/src/app-manifest.json', repoRoot), 'utf8'))
const designSystem = readFileSync(new URL('docs/ui/trada-ui-design-system.md', repoRoot), 'utf8')
const runtimeEnabledApps = appManifest.apps.filter((app) => app.runtimeEnabled)
const appIndexes = new Map(runtimeEnabledApps.map((app) => [
  app.key,
  readFileSync(new URL(`${app.frontend.workspace}/index.html`, repoRoot), 'utf8'),
]))
const { TRADA_APP_SWITCH_OPTIONS } = await tsImport('../src/appSwitch.ts', import.meta.url)
const appSwitchOptions = new Map(TRADA_APP_SWITCH_OPTIONS.map((option) => [option.key, option]))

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
  assert.match(designSystem, /packages\/shared\/src\/app-manifest\.json/)
  assert.match(designSystem, /禁止手写固定数量的应用数组/)
  assert.match(designSystem, /frontend\/packages\/ui\/test\/app-entrypoints\.test\.mjs/)
})

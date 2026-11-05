import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import test from 'node:test'
import ts from 'typescript'
import { collectCssRules, readCssBundle, splitSelectorList } from './css-test-utils.mjs'

const repo = new URL('../../../', import.meta.url)
const read = path => readFile(new URL(path, repo), 'utf8')
const manifest = JSON.parse(await read('trada/foundation/shared/src/app-manifest.json'))
const apps = manifest.apps.filter(app => app.runtimeEnabled && app.frontend)
async function files(directory) {
  const entries = await readdir(directory, { withFileTypes: true })
  return (await Promise.all(entries.map(entry => {
    const url = new URL(entry.name + (entry.isDirectory() ? '/' : ''), directory)
    return entry.isDirectory() ? files(url) : /\.(css|tsx)$/.test(entry.name) && !/\.test\./.test(entry.name) ? [url] : []
  }))).flat()
}
const sources = (await Promise.all(apps.map(async app => {
  const paths = await files(new URL(`${app.frontend.workspace}/src/`, repo))
  return Promise.all(paths.map(async path => ({ app: app.key, path, source: await readFile(path, 'utf8') })))
}))).flat()

test('both shared style entry points deliver floating styles to every runtime app', async () => {
  const components = await readCssBundle(new URL('trada/design-system/src/styles/components.css', repo))
  const aggregate = await read('trada/design-system/src/styles.css')
  // CSS imports must precede style rules or the browser silently drops them.
  assert.match(components.trimStart(), /^@import ['"]\.\/floating\.css['"];/)
  assert.match(aggregate, /@import ['"]\.\/styles\/components\.css['"];/)
  for (const app of apps) {
    const imports = sources.filter(entry => entry.app === app.key).map(entry => entry.source).join('\n')
    assert.match(imports, /(?:import\s+|@import\s+)['"]@trada\/ui\/(?:styles\.css|styles\/components\.css)['"]/, app.key)
  }
})

test('application adapters cannot override the geometry, chrome, or motion of shared floating surfaces', () => {
  const surfaceClasses = new Set(['choice-select-popover', 'sidebar-app-switch__menu', 'help-tip-tooltip', 'permission-debug-floating'])
  for (const { path, source } of sources.filter(entry => entry.path.pathname.endsWith('.tsx'))) {
    const tree = ts.createSourceFile(path.pathname, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
    const visit = node => {
      if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && node.tagName.getText(tree) === 'FloatingPopover') {
        for (const prop of node.attributes.properties) {
          if (ts.isJsxAttribute(prop) && prop.name.getText(tree) === 'className' && prop.initializer && ts.isStringLiteral(prop.initializer)) {
            prop.initializer.text.split(/\s+/).filter(Boolean).forEach(value => surfaceClasses.add(value))
          }
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(tree)
  }
  const violations = []
  for (const { path, source } of sources.filter(entry => entry.path.pathname.endsWith('.css'))) {
    for (const { selector, body } of collectCssRules(source)) {
      for (const single of splitSelectorList(selector)) {
        const rootClass = single.trim().match(/^\.([\w-]+)(?:\[[^\]]*\]|:[\w-]+(?:\([^)]*\))?)*$/)?.[1]
        if (!rootClass || (!surfaceClasses.has(rootClass) && !rootClass.startsWith('trada-floating-'))) continue
        const forbidden = [...body.matchAll(/(?:^|;)\s*((?:position|inset(?:-[\w-]+)?|top|bottom|left|right|z-index|animation(?:-[\w-]+)?|transform(?:-origin)?|background(?:-[\w-]+)?|box-shadow|border(?:-[\w-]+)?))\s*:/g)]
        for (const match of forbidden) violations.push(`${path.pathname.slice(repo.pathname.length)}: ${single} owns ${match[1]}`)
      }
    }
  }
  assert.deepEqual(violations, [])
})

test('floating infrastructure has no dependency on an application lifecycle or business adapter', async () => {
  const source = await read('trada/design-system/src/floating.tsx')
  const tree = ts.createSourceFile('floating.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const imports = tree.statements.filter(ts.isImportDeclaration).map(node => node.moduleSpecifier.text)
  assert.deepEqual(imports.filter(specifier => !['react', 'react-dom', './scrollArea'].includes(specifier)), [])
  for (const app of ['formdesk', 'stoka', 'expenses', 'richer']) {
    const appSources = sources.filter(entry => entry.app === app).map(entry => entry.source).join('\n')
    assert.match(appSources, /from ['"]@trada\/ui\/floating['"]/, `${app} source tree`)
  }
})

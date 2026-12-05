import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import test from 'node:test'
import ts from 'typescript'
import { JSDOM } from 'jsdom'
import { collectCssRules, splitSelectorList } from './css-test-utils.mjs'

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
const sources = [
  ...(await Promise.all(apps.map(async app => {
    const paths = await files(new URL(`${app.frontend.workspace}/src/`, repo))
    return Promise.all(paths.map(async path => ({ app: app.key, path, source: await readFile(path, 'utf8') })))
  }))).flat(),
  ...(await Promise.all((await files(new URL('frontend/integrations/', repo))).map(async path => ({
    app: 'integrations',
    path,
    source: await readFile(path, 'utf8'),
  })))),
]

test('both shared style entry points deliver floating styles to every runtime app', async () => {
  const cssImports = css => {
    const dom = new JSDOM('<!doctype html><style></style>', { url: 'https://example.test/' })
    const style = dom.window.document.querySelector('style')
    style.textContent = css
    const rules = Array.from(style.sheet.cssRules)
    const imports = rules.filter(rule => rule.type === dom.window.CSSRule.IMPORT_RULE)
    const result = { imports: imports.map(rule => rule.href), firstIsImport: rules[0]?.type === dom.window.CSSRule.IMPORT_RULE }
    dom.window.close()
    return result
  }
  const components = cssImports(await read('trada/design-system/src/styles/components.css'))
  const aggregate = cssImports(await read('trada/design-system/src/styles.css'))
  // Imports must precede style rules or the browser silently drops them.
  assert.equal(components.firstIsImport, true)
  assert.equal(components.imports[0], './floating.css')
  assert.ok(aggregate.imports.includes('./styles/components.css'))
  for (const app of apps) {
    const imports = sources.filter(entry => entry.app === app.key).flatMap(entry => {
      if (entry.path.pathname.endsWith('.css')) return cssImports(entry.source).imports
      const tree = ts.createSourceFile(entry.path.pathname, entry.source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
      return tree.statements.filter(ts.isImportDeclaration).map(node => node.moduleSpecifier.text)
    })
    assert.ok(imports.some(specifier => ['@trada/ui/styles.css', '@trada/ui/styles/components.css'].includes(specifier)), app.key)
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
  assert.deepEqual(imports.filter(specifier => !['react', 'react-dom', './ime', './scrollArea'].includes(specifier)), [])
  for (const app of ['formdesk', 'stoka', 'expenses', 'richer']) {
    const imports = sources.filter(entry => entry.app === app && entry.path.pathname.endsWith('.tsx')).flatMap(entry => {
      const tree = ts.createSourceFile(entry.path.pathname, entry.source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
      return tree.statements.filter(ts.isImportDeclaration).map(node => node.moduleSpecifier.text)
    })
    assert.ok(imports.includes('@trada/ui/floating'), `${app} source tree`)
  }
})

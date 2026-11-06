import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import test from 'node:test'
import ts from 'typescript'
import { JSDOM } from 'jsdom'

const repo = new URL('../../../', import.meta.url)
const read = (path) => readFile(new URL(path, repo), 'utf8')
const manifest = JSON.parse(await read('trada/foundation/shared/src/app-manifest.json'))
const apps = manifest.apps.filter((app) => app.runtimeEnabled && app.frontend)
const uiRoot = new URL('trada/design-system/', repo)
const uiExports = JSON.parse(await read('trada/design-system/package.json')).exports
const groups = [
  ['workspaceTabs', 'WorkspaceTabsPage'],
  ['deletionNotices', 'DeletionNoticeCenter'],
  ['pendingCount', 'PendingCount'],
]

async function walk(directory) {
  const entries = await readdir(directory, { withFileTypes: true })
  return (await Promise.all(entries.map((entry) => {
    const url = new URL(entry.name + (entry.isDirectory() ? '/' : ''), directory)
    if (entry.isDirectory()) return walk(url)
    return /\.(css|[cm]?[jt]sx?)$/.test(entry.name) && !/\.test\./.test(entry.name) ? [url] : []
  }))).flat()
}

// Read @import targets from the CSSOM a browser would build for this source.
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

function resolveSpecifier(specifier, importer) {
  if (specifier.startsWith('@trada/ui/')) {
    const target = uiExports['./' + specifier.slice('@trada/ui/'.length)]
    assert.equal(typeof target, 'string', specifier + ': missing @trada/ui CSS export')
    return new URL(target, uiRoot)
  }
  if (!specifier.startsWith('.')) return null
  return new URL(specifier, importer)
}

async function reachableCss(roots) {
  const reached = new Set()
  const queue = [...roots]
  while (queue.length > 0) {
    const url = queue.pop()
    if (reached.has(url.href)) continue
    reached.add(url.href)
    const css = await readFile(url, 'utf8')
    for (const specifier of cssImports(css)) {
      const target = resolveSpecifier(specifier, url)
      if (target) queue.push(target)
    }
  }
  return reached
}

for (const app of apps) {
  test(app.key + ' loads the grouped CSS required by its components', async () => {
    const files = await walk(new URL(app.frontend.workspace + '/src/', repo))
    const contents = await Promise.all(files.map(async (url) => ({ url, text: await readFile(url, 'utf8') })))
    const used = groups.filter(([moduleKey]) => contents.some(({ text }) => text.includes('@trada/ui/' + moduleKey)))
    if (used.length === 0) return
    const roots = []
    for (const { url, text } of contents) {
      if (url.pathname.endsWith('.css')) continue
      const ast = ts.createSourceFile(url.pathname, text, ts.ScriptTarget.Latest, true, url.pathname.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
      function visit(node) {
        if (ts.isImportDeclaration(node) && !node.importClause && ts.isStringLiteralLike(node.moduleSpecifier) && node.moduleSpecifier.text.endsWith('.css')) {
          const target = resolveSpecifier(node.moduleSpecifier.text, url)
          if (target) roots.push(target)
        }
        ts.forEachChild(node, visit)
      }
      visit(ast)
    }
    const reached = await reachableCss(roots)
    for (const [moduleKey, component] of used) {
      const target = new URL('src/styles/' + moduleKey + '.css', uiRoot)
      assert.ok(reached.has(target.href), app.key + ': ' + component + ' needs ' + moduleKey + '.css in its reachable CSS chain')
    }
  })
}

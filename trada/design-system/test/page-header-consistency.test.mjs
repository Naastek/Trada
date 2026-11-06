import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import test from 'node:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { JSDOM } from 'jsdom'
import { tsImport } from 'tsx/esm/api'
import ts from 'typescript'
import { collectCssRules, readCssBundle, splitSelectorList, stripCssComments } from './css-test-utils.mjs'

const repoRoot = new URL('../../../', import.meta.url)
const { Page } = await tsImport('../src/surfaces.tsx', import.meta.url)
const h = React.createElement
const render = props => new JSDOM(renderToStaticMarkup(h(Page, props, h('p', null, 'Content')))).window.document
const parse = (file, source) => ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
function nodes(root, predicate) { const found = []; function visit(n) { if (predicate(n)) found.push(n); ts.forEachChild(n, visit) } visit(root); return found }
async function appSourceFiles(dir) {
  const entries = await readdir(dir, { withFileTypes: true })
  return (await Promise.all(entries.map(e => e.isDirectory() ? appSourceFiles(new URL(`${e.name}/`, dir)) : e.isFile() && /\.(ts|tsx)$/.test(e.name) && !/\.test\./.test(e.name) ? [new URL(e.name, dir)] : []))).flat()
}

test('Page renders accessible compact and visible title variants', () => {
  const compact = render({ title: 'Title', description: 'Description' })
  assert.equal(compact.querySelector('h1').textContent, 'Title')
  assert.ok(compact.querySelector('h1').classList.contains('sr-only'))
  assert.equal(compact.body.textContent.includes('Description'), false)
  assert.equal(compact.querySelector('.workspace-content').textContent, 'Content')
  const visible = render({ title: 'Title', description: 'Description', showTitle: true })
  assert.equal(visible.querySelector('h1').textContent, 'Title')
  assert.equal(visible.querySelector('h1').classList.contains('sr-only'), false)
  assert.equal(visible.querySelector('.workspace-header__description').textContent, 'Description')
})
test('Page content uses the shared vertical rhythm', () => {
  const foundation = collectCssRules(readCssBundle(new URL('../src/styles/tokens.css', import.meta.url)))
  const components = collectCssRules(readCssBundle(new URL('../src/styles/components.css', import.meta.url)))
  const content = components.find(r => splitSelectorList(r.selector).includes('.workspace-content'))
  assert.ok(content)
  const declarations = body => Object.fromEntries(stripCssComments(body).split(';').map(d => d.split(/:(.+)/s).map(x => x.trim())).filter(d => d.length >= 2))
  assert.equal(declarations(content.body).display, 'grid')
  assert.equal(declarations(content.body).gap, 'var(--page-content-gap)')
  assert.ok(foundation.some(r => declarations(r.body)['--page-content-gap'] === 'var(--panel-gap)'))
})
test('Stoka re-exports Page from shared surfaces', async () => {
  const tree = parse('Primitives.ts', await readFile(new URL('frontend/apps/stoka/src/components/Primitives.ts', repoRoot), 'utf8'))
  assert.ok(nodes(tree, n => ts.isExportDeclaration(n) && n.moduleSpecifier?.text === '@trada/ui/surfaces' && n.exportClause && ts.isNamedExports(n.exportClause) && n.exportClause.elements.some(e => e.name.text === 'Page')).length === 1)
})
test('app Page entry points use the shared component and do not hand-code its header', async () => {
  const roots = ['formdesk', 'seal', 'expenses', 'richer', 'platform']
  for (const app of roots) {
    let count = 0
    for (const file of await appSourceFiles(new URL(`frontend/apps/${app}/src/`, repoRoot))) {
      const tree = parse(file.pathname, await readFile(file, 'utf8'))
      const imports = nodes(tree, n => ts.isImportDeclaration(n) && n.moduleSpecifier.text === '@trada/ui/surfaces').flatMap(n => n.importClause?.namedBindings && ts.isNamedImports(n.importClause.namedBindings) ? n.importClause.namedBindings.elements.filter(e => (e.propertyName ?? e.name).text === 'Page').map(e => e.name.text) : [])
      const pages = nodes(tree, n => (ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) && ts.isIdentifier(n.tagName) && n.tagName.text === 'Page')
      if (pages.length) { count += pages.length; assert.ok(imports.includes('Page'), `${file.pathname} must import shared Page`) }
    }
    assert.ok(count, `${app} must render shared Page`)
  }
  for (const file of await appSourceFiles(new URL('frontend/apps/', repoRoot))) {
    const tree = parse(file.pathname, await readFile(file, 'utf8'))
    const headers = nodes(tree, n => ts.isJsxAttribute(n) && n.name.text === 'className' && n.initializer && ts.isStringLiteral(n.initializer) && n.initializer.text.split(/\s+/).includes('workspace-header'))
    assert.equal(headers.length, 0, file.pathname)
  }
})

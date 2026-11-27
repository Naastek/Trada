import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { JSDOM } from 'jsdom'
import { tsImport } from 'tsx/esm/api'
import ts from 'typescript'

const root = new URL('../../../', import.meta.url)
const manifest = JSON.parse(await readFile(new URL('trada/foundation/shared/src/app-manifest.json', root), 'utf8'))
const { TRADA_APP_CATEGORIES, buildTradaAppSwitchOptions, groupAppSwitchOptions } = await tsImport('../src/appSwitch.ts', import.meta.url)
const expected = { passauth: 'PassAuth', formdesk: 'FormDesk', stoka: 'Stoka', seal: 'Seal', expenses: 'Expenses', richer: 'Richer', calculator: 'Calculator', folio: 'Folio', buttercheck: 'Buttercheck', label: 'Label', pacta: 'Pacta' }
const expectedChineseNames = { passauth: '账号中心', formdesk: '制单', stoka: '计划', seal: '用印归档', expenses: '费用报销', richer: '管理会计', calculator: '盈利测算', folio: '资料中心', buttercheck: '为了黄油！', label: '样品标签', pacta: '合同履约' }

test('runtime App names and Chinese names come from the unique manifest source of truth', () => {
  const apps = manifest.apps.filter(app => app.runtimeEnabled)
  assert.deepEqual(Object.fromEntries(apps.map(app => [app.key, app.label])), expected)
  assert.deepEqual(Object.fromEntries(apps.map(app => [app.key, app.chineseName])), expectedChineseNames)
  assert.equal(new Set(apps.map(app => app.label)).size, apps.length)
  assert.equal(new Set(apps.map(app => app.chineseName)).size, apps.length)
  for (const app of apps) assert.match(app.label, /^[A-Za-z]+$/)
  const renamed = apps.map(app => ({ ...app, label: `Brand-${app.key}`, chineseName: `中文-${app.key}` }))
  for (const option of buildTradaAppSwitchOptions(renamed)) {
    assert.equal(option.label, `Brand-${option.key}`)
    assert.equal(option.description, `中文-${option.key}`)
  }
})

test('the independent launcher matches shared Chinese categories, brands and ordering', async () => {
  const html = await readFile(new URL('frontend/apps/platform/static/index.html', root), 'utf8')
  const dom = new JSDOM(html)
  const groups = groupAppSwitchOptions(buildTradaAppSwitchOptions(manifest.apps))
  const sections = [...dom.window.document.querySelectorAll('.launcher-group')]
  assert.deepEqual(sections.map(section => section.dataset.category), groups.map(group => group.key))
  for (const [i, section] of sections.entries()) {
    assert.equal(section.querySelector('.launcher-group-heading').textContent.trim(), groups[i].label)
    assert.deepEqual([...section.querySelectorAll('a')].map(link => [link.getAttribute('href'), link.querySelector('strong').textContent, link.querySelector('span').textContent]),
      groups[i].options.map(option => [option.href, option.description, option.label]))
  }
  const shell = await readFile(new URL('../src/shell.tsx', import.meta.url), 'utf8')
  const ast = ts.createSourceFile('shell.tsx', shell, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  let usesEnglishLabel = false
  function visit(node) {
    if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'group' && node.name.text === 'englishLabel') usesEnglishLabel = true
    ts.forEachChild(node, visit)
  }
  visit(ast)
  assert.equal(usesEnglishLabel, false)
  for (const category of TRADA_APP_CATEGORIES) assert.match(category.label, /[\u4e00-\u9fff]/)
  dom.window.close()
})

import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { collectCssRules, stripCssComments } from './css-test-utils.mjs'

function inspectTokens(source) {
  const css = stripCssComments(source)
  const issues = []
  if (/@(?:import|font-face|keyframes)\b/.test(css)) issues.push('token entry has runtime style side effects')
  const rules = collectCssRules(css)
  const values = new Map()
  for (const rule of rules) {
    if (!/^:root(?:\[data-theme-scheme="(?:light|dark)"\])?(?:\[data-theme="(?:indigo|terracotta|graphite)"\])?$/.test(rule.selector) && !/^\[data-theme-swatch="(?:turquoise|indigo|terracotta|graphite)"\]$/.test(rule.selector)) issues.push(`non-token selector: ${rule.selector}`)
    for (const declaration of rule.body.split(';').map(value => value.trim()).filter(Boolean)) {
      const match = declaration.match(/^(--[\w-]+)\s*:\s*([\s\S]+)$/)
      if (!match) { issues.push(`non-token declaration: ${declaration}`); continue }
      const [, name, value] = match
      if (!values.has(name)) values.set(name, [])
      values.get(name).push(value)
      if (name.startsWith('--trada-ref-') && /var\(/.test(value)) issues.push(`reference token depends on another layer: ${name}`)
      if (!name.startsWith('--trada-ref-') && /#[\da-f]{3,8}\b|rgba?\(/i.test(value)) issues.push(`raw color outside reference palette: ${name}`)
    }
  }
  const edges = new Map([...values].map(([name, alternatives]) => [name,
    new Set(alternatives.flatMap(value => [...value.matchAll(/var\(\s*(--[\w-]+)/g)].map(match => match[1]))),
  ]))
  const complete = new Set()
  function visit(name, stack = []) {
    if (stack.includes(name)) { issues.push(`token cycle: ${[...stack, name].join(' -> ')}`); return }
    if (complete.has(name)) return
    for (const dependency of edges.get(name) ?? []) {
      if (!values.has(dependency)) issues.push(`unresolved token: ${name} -> ${dependency}`)
      else visit(dependency, [...stack, name])
    }
    complete.add(name)
  }
  for (const name of values.keys()) visit(name)
  return { issues, values }
}

test('token contract rejects missing, cyclic, reverse-layer and styling dependencies', () => {
  const cases = [
    ':root { --color-text: var(--missing); }',
    ':root { --a: var(--b); --b: var(--a); }',
    ':root { --trada-ref-green: var(--color-brand); --color-brand: #123; }',
    ':root { --color-danger: rgb(255, 0, 0); }',
    ':root { color: red; }',
    '.button { --size: 32px; }',
    ':root[data-theme="unknown"] { --size: 32px; }',
    ':root[data-theme-scheme="unknown"] { --size: 32px; }',
    ':root[data-theme-scheme="dark"] .button { --size: 32px; }',
    ':root[data-theme-scheme="dark"] { color-scheme: dark; }',
    ':root[data-theme="indigo"] { color: red; }',
    '@import "./base.css"; :root { --size: 32px; }',
  ]
  for (const source of cases) assert.ok(inspectTokens(source).issues.length > 0, source)
  assert.deepEqual(inspectTokens(':root { --trada-ref-ink: #123; --color-text: var(--trada-ref-ink); --size: 32px; } @media (pointer: coarse) { :root { --size: 42px; } }').issues, [])
})

test('public tokens are self-contained and preserve controlled presets, default palette and density', async () => {
  const source = await readFile(new URL('../src/styles/tokens.css', import.meta.url), 'utf8')
  const { issues, values } = inspectTokens(source)
  assert.deepEqual(issues, [])
  const publicPackage = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
  assert.equal(publicPackage.exports['./styles/tokens.css'], './src/styles/tokens.css')
  // These are intentional public compatibility values, not a generated snapshot.
  assert.deepEqual(values.get('--trada-ref-green-700'), ['#1c4a3f'])
  assert.deepEqual(values.get('--trada-ref-sand-200'), ['#e8e4db'])
  assert.deepEqual(values.get('--color-panel'), ['var(--trada-ref-sand-25)', 'var(--trada-ref-dark-surface)'])
  assert.deepEqual(values.get('--trada-control-height'), ['32px', '42px'])
  assert.deepEqual(values.get('--radius'), ['8px'])
  assert.deepEqual(values.get('--radius-sm'), ['6px'])
  const layers = ['table-header', 'mobile-header', 'modal', 'popover', 'session-gate']
    .map(name => Number(values.get(`--trada-z-${name}`)?.[0]))
  assert.ok(layers.every((value, index) => Number.isFinite(value) && (index === 0 || value > layers[index - 1])))
})

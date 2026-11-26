import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { collectCssRules, splitSelectorList } from './css-test-utils.mjs'
const css = readFileSync(new URL('../src/styles/tokens.css', import.meta.url), 'utf8')
const rules = collectCssRules(css)
const declarations = selector => Object.fromEntries(rules.filter(rule => rule.atRules.length === 0 && splitSelectorList(rule.selector).includes(selector)).flatMap(rule => rule.body.split(';').map(declaration => {
  const colon = declaration.indexOf(':')
  return colon < 0 ? null : [declaration.slice(0, colon).trim(), declaration.slice(colon + 1).trim()]
}).filter(Boolean)))
const base = declarations(':root')
function color(key, tokens) {
  const value = tokens[key]
  const variable = /^var\((--[\w-]+)\)$/.exec(value)
  return variable ? color(variable[1], tokens) : value
}
function luminance(hex) {
  assert.match(hex, /^#[0-9a-f]{6}$/i)
  const channels = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255).map(c => c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4)
  return channels[0] * .2126 + channels[1] * .7152 + channels[2] * .0722
}
function ratio(a, b) { const [dark, light] = [luminance(a), luminance(b)].sort((x, y) => x - y); return (light + .05) / (dark + .05) }
for (const scheme of ['light', 'dark']) for (const preset of ['turquoise', 'indigo', 'terracotta', 'graphite']) {
  test(`${scheme}/${preset} small feedback text and primary labels meet 4.5:1 on declared surfaces`, () => {
    const override = declarations(`:root[data-theme="${preset}"]`)
    const dark = scheme === 'dark' ? declarations(':root[data-theme-scheme="dark"]') : {}
    const darkBrand = scheme === 'dark' ? declarations(`:root[data-theme-scheme="dark"][data-theme="${preset}"]`) : {}
    const tokens = { ...base, ...override, ...dark, ...darkBrand }
    for (const [foreground, background] of [
      ['--color-text-muted', '--color-surface'], ['--color-text-muted', '--color-surface-muted'], ['--color-text-muted', '--color-app-bg'],
      ['--color-warning', '--color-warning-soft'], ['--color-ok', '--color-ok-soft'], ['--color-danger', '--color-danger-soft'],
      ['--color-brand-contrast', '--color-brand'], ['--color-brand-contrast', '--color-brand-strong'],
      ['--color-brand-strong', '--color-brand-soft'], ['--color-brand-strong', '--color-surface'],
      ['--color-sidebar-text', '--color-sidebar-bg'],
      ['--color-text', '--surface-layer-1'], ['--color-text', '--surface-layer-2'], ['--color-text', '--control-bg-on-layer'],
    ]) assert.ok(ratio(color(foreground, tokens), color(background, tokens)) >= 4.5, `${foreground} on ${background}`)
  })
}

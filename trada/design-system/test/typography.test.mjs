import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile, readdir } from 'node:fs/promises'
import test from 'node:test'
import { JSDOM, VirtualConsole } from 'jsdom'
import { collectCssRules, splitSelectorList } from './css-test-utils.mjs'

const styles = new URL('../src/styles/', import.meta.url)
const frontend = new URL('../../../frontend/', import.meta.url)
async function cssFiles(directory) {
  return (await Promise.all((await readdir(directory, { withFileTypes: true })).map(entry => {
    if (['node_modules', 'dist', 'dist-selector'].includes(entry.name)) return []
    const url = new URL(entry.name + (entry.isDirectory() ? '/' : ''), directory)
    return entry.isDirectory() ? cssFiles(url) : entry.name.endsWith('.css') ? [url] : []
  }))).flat()
}
const declarations = rule => Object.fromEntries(rule.body.split(';').map(part => { const i = part.indexOf(':'); return i < 0 ? null : [part.slice(0, i).trim(), part.slice(i + 1).trim()] }).filter(Boolean))
const parse = css => collectCssRules(css.replace(/@import\s+[^;]+;/g, '').replace(/@font-face\s*\{/g, '.__font_face {'))
const dom = new JSDOM('<!doctype html><style></style>', { url: 'https://example.test/', virtualConsole: new VirtualConsole() })
const imports = css => {
  const style = dom.window.document.querySelector('style')
  style.textContent = css
  return [...dom.window.document.styleSheets[0].cssRules].filter(rule => rule.type === 3).map(rule => rule.href)
}

test('all browser typography uses shared tokens and no remote font services', async () => {
  for (const url of await cssFiles(frontend)) {
    const css = await readFile(url, 'utf8')
    assert.ok(!imports(css).some(href => /fonts\.(googleapis|gstatic)\.com/.test(href)), url.pathname)
    for (const rule of parse(css)) for (const [property, value] of Object.entries(declarations(rule))) {
      assert.ok(!/fonts\.(googleapis|gstatic)\.com/.test(value), url.pathname)
      if (url.href !== new URL('typography.css', styles).href) {
        assert.ok(!['--font-body', '--font-display', '--font-mono', '--font-numeric'].includes(property), url.pathname)
        if (property === 'font-family') assert.ok(!/PingFang|Microsoft YaHei|SFMono|ui-sans-serif/.test(value), url.pathname)
      }
    }
  }
  const css = await readFile(new URL('typography.css', styles), 'utf8')
  const root = parse(css).find(rule => splitSelectorList(rule.selector).includes(':root'))
  const tokens = declarations(root)
  for (const [name, families] of Object.entries({ body: ['Hanken Grotesk', 'Noto Sans SC'], display: ['Newsreader', 'Noto Serif SC'], mono: ['Spline Sans Mono', 'Noto Sans SC'] })) {
    const stack = tokens[`--font-${name}`].split(',').map(family => family.trim().replace(/^['"]|['"]$/g, ''))
    assert.deepEqual(stack.slice(0, 2), families)
  }
  assert.ok(imports(await readFile(new URL('foundation.css', styles), 'utf8')).includes('./typography.css'))
})

test('vendored font slices are licensed, intact WOFF2 files and cover Chinese and numeric text', async () => {
  const manifest = JSON.parse(await readFile(new URL('fonts/sources.json', styles), 'utf8'))
  assert.equal(manifest.length, 6)
  for (const family of manifest) {
    const root = new URL(`fonts/${family.id}/`, styles)
    assert.ok((await readFile(new URL('LICENSE', root), 'utf8')).includes('SIL OPEN FONT LICENSE'))
    const css = await readFile(new URL('face.css', root), 'utf8')
    assert.deepEqual(imports(css), [])
    const faces = parse(css).filter(rule => rule.selector === '.__font_face').map(declarations)
    assert.ok(faces.length > 0)
    const ranges = []
    for (const face of faces) {
      assert.equal(face['font-display'], 'swap')
      assert.ok(/^\d+\s+\d+$/.test(face['font-weight']))
      assert.ok(face['unicode-range'])
      assert.ok(!/https?:|local\(/.test(face.src))
      const file = new RegExp(`^url\\(/trada/fonts/${family.id}/([^)]*)\\)`).exec(face.src)?.[1]
      assert.ok(file && family.files[file], `Missing provenance: ${file}`)
      const bytes = await readFile(new URL(file, root))
      assert.equal(bytes.subarray(0, 4).toString(), 'wOF2')
      assert.equal(createHash('sha256').update(bytes).digest('hex'), family.files[file])
      for (const range of face['unicode-range'].split(',')) {
        const [, first, last] = /^U\+([0-9a-f]+)(?:-([0-9a-f]+))?$/i.exec(range.trim()) ?? []
        assert.ok(first, `Invalid unicode range ${range}`)
        ranges.push([parseInt(first, 16), parseInt(last || first, 16)])
      }
    }
    if (family.id.startsWith('noto-')) for (const character of '制单库存用印报销利润测算账号，。（）￥0123456789') {
      const point = character.codePointAt(0)
      assert.ok(ranges.some(([first, last]) => point >= first && point <= last), `${family.id}: ${character}`)
    }
  }
})

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile, readdir } from 'node:fs/promises'
import test from 'node:test'

const styles = new URL('../src/styles/', import.meta.url)
const frontend = new URL('../../../frontend/', import.meta.url)

async function cssFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true })
  return (await Promise.all(entries.map((entry) => {
    if (['node_modules', 'dist', 'dist-selector'].includes(entry.name)) return []
    const url = new URL(entry.name + (entry.isDirectory() ? '/' : ''), directory)
    return entry.isDirectory() ? cssFiles(url) : entry.name.endsWith('.css') ? [url] : []
  }))).flat()
}

test('all browser typography uses shared tokens and no remote font services', async () => {
  for (const url of await cssFiles(frontend)) {
    const css = await readFile(url, 'utf8')
    assert.doesNotMatch(css, /fonts\.(googleapis|gstatic)\.com/, url.pathname)
    if (url.href !== new URL('typography.css', styles).href) {
      assert.doesNotMatch(css, /--font-(?:body|display|mono|numeric)\s*:/, url.pathname)
      // System fonts are fallbacks owned by the shared typography entry only.
      assert.doesNotMatch(css, /font-family\s*:[^;{}]*(?:PingFang|Microsoft YaHei|SFMono|ui-sans-serif)/, url.pathname)
    }
  }
  const tokens = await readFile(new URL('typography.css', styles), 'utf8')
  assert.match(tokens, /--font-body:\s*"Hanken Grotesk", "Noto Sans SC"/)
  assert.match(tokens, /--font-display:\s*"Newsreader", "Noto Serif SC"/)
  assert.match(tokens, /--font-mono:\s*"Spline Sans Mono", "Noto Sans SC"/)
  assert.match(await readFile(new URL('foundation.css', styles), 'utf8'), /@import ['"]\.\/typography\.css['"]/)
})

test('vendored font slices are licensed, intact WOFF2 files and cover Chinese and numeric text', async () => {
  const manifest = JSON.parse(await readFile(new URL('fonts/sources.json', styles), 'utf8'))
  assert.equal(manifest.length, 6)
  for (const family of manifest) {
    const root = new URL(`fonts/${family.id}/`, styles)
    assert.match(await readFile(new URL('LICENSE', root), 'utf8'), /SIL OPEN FONT LICENSE/)
    const css = await readFile(new URL('face.css', root), 'utf8')
    assert.doesNotMatch(css, /https?:|local\(/)
    const faces = [...css.matchAll(/@font-face\s*\{([^}]+)\}/g)].map((match) => match[1])
    assert.ok(faces.length > 0)
    for (const face of faces) {
      assert.match(face, /font-display: swap/)
      assert.match(face, /font-weight: \d+ \d+/)
      assert.match(face, /unicode-range:/)
      const file = /url\(\.\/([^)]*)\)/.exec(face)?.[1]
      assert.ok(file && family.files[file], `Missing provenance: ${file}`)
      const bytes = await readFile(new URL(file, root))
      assert.equal(bytes.subarray(0, 4).toString(), 'wOF2')
      assert.equal(createHash('sha256').update(bytes).digest('hex'), family.files[file])
    }
    if (family.id.startsWith('noto-')) {
      const ranges = [...css.matchAll(/U\+([0-9a-f]+)(?:-([0-9a-f]+))?/gi)]
        .map(([, first, last]) => [parseInt(first, 16), parseInt(last || first, 16)])
      for (const character of '制单库存用印报销利润测算账号，。（）￥0123456789') {
        const point = character.codePointAt(0)
        assert.ok(ranges.some(([first, last]) => point >= first && point <= last), `${family.id}: ${character}`)
      }
    }
  }
})

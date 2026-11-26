import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { appStyles } from '../tests/fixtures/appTestFixtures'
import { readSealAppStyles } from '../tests/fixtures/readAppStyles'

const entry = readFileSync(resolve(__dirname, './App.styles.css'), 'utf8')
const main = readFileSync(resolve(__dirname, './main.tsx'), 'utf8')

describe('Seal CSS entry closure', () => {
  it('loads every local section in the original cascade order', () => {
    expect(main).toContain("import './App.styles.css'")
    expect(entry).toBe([
      "@import './App.css';",
      "@import './App.pdf.css';",
      "@import './App.archive.css';",
      "@import './App.assets.css';",
      '',
    ].join('\n'))
    expect(appStyles).toContain('.pdf-workspace {')
    expect(appStyles).toContain('.archive-view {')
    expect(appStyles).toContain('.asset-list-panel {')
    expect(appStyles).toContain('.feishu-import-failure-card--offline .feishu-import-failure-card__heading {')
  })

  it('keeps shared fullscreen, sidebar, and theme-preset ownership across the full closure', () => {
    expect(appStyles).not.toMatch(/(?:^|\n)\s*\.loading-screen\s*[,{]/)
    expect(appStyles).not.toMatch(/\.sidebar(?![-\w])/)
    expect(appStyles).not.toMatch(/data-theme|theme-choice|theme-swatch/)
    expect(appStyles).not.toMatch(/--color-(?:brand|sidebar)(?:-[\w-]+)?\s*:/)
  })

  it('recursively expands nested and repeated local imports while retaining external imports', () => {
    const sources = new Map([
      ['/fixture/entry.css', "@import '@trada/ui/styles/foundation.css';\n@import './nested.css';\n@import './nested.css';\n"],
      ['/fixture/nested.css', ".first {}\n@import './leaf.css';\n"],
      ['/fixture/leaf.css', ".leaf {}\n"],
    ])
    const readSource = (path: string) => {
      const source = sources.get(path)
      if (source === undefined) throw new Error(`Missing synthetic CSS: ${path}`)
      return source
    }
    expect(readSealAppStyles('/fixture/entry.css', readSource)).toBe(
      "@import '@trada/ui/styles/foundation.css';\n.first {}\n.leaf {}\n.first {}\n.leaf {}\n",
    )
  })

  it('returns a nonempty source with no relative import, and rejects cycles and empty closures', () => {
    const sources = new Map([
      ['/fixture/plain.css', "@import '@trada/ui/styles/foundation.css';\n.plain {}\n"],
      ['/fixture/a.css', "@import './b.css';\n"],
      ['/fixture/b.css', "@import './a.css';\n"],
      ['/fixture/empty.css', ''],
    ])
    const readSource = (path: string) => {
      const source = sources.get(path)
      if (source === undefined) throw new Error(`Missing synthetic CSS: ${path}`)
      return source
    }
    expect(readSealAppStyles('/fixture/plain.css', readSource)).toBe(sources.get('/fixture/plain.css'))
    expect(() => readSealAppStyles('/fixture/a.css', readSource)).toThrow(/import cycle/)
    expect(() => readSealAppStyles('/fixture/empty.css', readSource)).toThrow(/closure is empty/)
  })

  it('includes narrow-screen workbench pane switching rules', () => {
    expect(appStyles).toContain('.seal-workbench-mobile-tabs {')
    expect(appStyles).toContain('.seal-workbench[data-mobile-pane="canvas"] > .workspace-side-panel-scroll-area')
    expect(appStyles).toContain('.seal-workbench[data-mobile-pane="tools"] > .pdf-panel')
  })
})

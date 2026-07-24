import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const appStyles = readFileSync(resolve(__dirname, 'App.css'), 'utf8')

describe('document preview modal layout', () => {
  it('shrink-wraps the desktop dialog around the paper without unused side space', () => {
    expect(appStyles).toMatch(
      /\.document-preview-modal__dialog\s*\{[^}]*width:\s*fit-content[^}]*max-width:\s*calc\(100vw - 4rem\)/s,
    )
    expect(appStyles).not.toMatch(
      /\.document-preview-modal__dialog\s*\{[^}]*width:\s*min\(92vw,\s*1440px\)/s,
    )
  })
})

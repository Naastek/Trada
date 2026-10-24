import { describe, expect, it } from 'vitest'
import { readPlatformAppStyles } from '../tests/fixtures/readAppStyles'

const appStyles = readPlatformAppStyles()

describe('Platform complete local CSS closure', () => {
  it('does not recreate the retired loading screen selector', () => {
    expect(appStyles).not.toMatch(/(?:^|\n)\s*\.loading-screen\s*[,{]/)
  })

  it('leaves theme presets and brand/sidebar tokens to the shared Design System', () => {
    expect(appStyles).not.toMatch(/data-theme|theme-choice|theme-swatch/)
    expect(appStyles).not.toMatch(/--color-(?:brand|sidebar)(?:-[\w-]+)?\s*:/)
  })
})

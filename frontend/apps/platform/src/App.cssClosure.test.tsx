import { describe, expect, it } from 'vitest'
import { readPlatformAppStyles } from '../tests/fixtures/readAppStyles'

const appStyles = readPlatformAppStyles()

describe('Platform complete local CSS closure', () => {
  it('does not recreate the retired loading screen selector', () => {
    expect(appStyles).not.toMatch(/(?:^|\n)\s*\.loading-screen\s*[,{]/)
  })

  it('keeps the fixed theme without local theme switch selectors', () => {
    expect(appStyles).not.toMatch(/data-theme|theme-choice|theme-swatch/)
  })
})

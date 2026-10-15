import { describe, expect, it } from 'vitest'
import { readonlyPreviewRead } from './readonlyPreviewPolicy.js'

describe('calculator preview private data and side-effect boundary', () => {
  it.each(["/bootstrap", "/calculations", "/future-unreviewed-route", "/unknown/credential"])('does not authorize %s', (path) => {
    expect(readonlyPreviewRead(path).actorCanRead).toBe(false)
    expect(readonlyPreviewRead('/api' + path).sideEffectFree).toBe(false)
  })
})

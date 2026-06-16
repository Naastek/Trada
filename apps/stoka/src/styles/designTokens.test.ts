import { describe, expect, it } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const stylesDir = join(process.cwd(), 'src/styles')
const colorLiteralPattern = /#[0-9a-fA-F]{3,8}\b|rgba?\(/g

function stripComments(source: string) {
  return source.replace(/\/\*[\s\S]*?\*\//g, '')
}

function stripRootTokenBlocks(source: string) {
  return source.replace(/:root(?:\[[^\]]+\])?\s*\{[^}]*\}/g, '')
}

function forbiddenColorLiterals(filename: string) {
  const filePath = join(stylesDir, filename)
  const source = stripComments(readFileSync(filePath, 'utf8'))
  const scanSource = filename === 'trada-redesign.css' ? stripRootTokenBlocks(source) : source
  return scanSource
    .split('\n')
    .flatMap((line, index) => {
      const matches = line.match(colorLiteralPattern)
      return matches ? matches.map((match) => `${filename}:${index + 1} ${match}`) : []
    })
}

describe('Stoka design token guardrails', () => {
  it('keeps Stoka CSS color values behind design-system tokens', () => {
    const violations = readdirSync(stylesDir)
      .filter((filename) => filename.endsWith('.css') && filename !== 'statusTokens.css')
      .flatMap((filename) => forbiddenColorLiterals(filename))

    expect(violations).toEqual([])
  })
})

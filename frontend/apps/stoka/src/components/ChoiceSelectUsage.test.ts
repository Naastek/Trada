import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const sourceRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const filePath = path.join(dir, entry)
    const stat = statSync(filePath)
    if (stat.isDirectory()) return sourceFiles(filePath)
    if (!/\.(tsx|ts)$/.test(entry)) return []
    if (/\.test\.(tsx|ts)$/.test(entry)) return []
    return [filePath]
  })
}

describe('ChoiceSelect usage', () => {
  it('keeps Stoka dropdowns on the shared choice select instead of native select elements', () => {
    const nativeSelects = sourceFiles(sourceRoot)
      .flatMap((filePath) => {
        const source = readFileSync(filePath, 'utf8')
        return [...source.matchAll(/<select\b/g)].map((match) => ({
          file: path.relative(sourceRoot, filePath),
          index: match.index,
        }))
      })

    expect(nativeSelects).toEqual([])
  })

  it('keeps Shipment required SelectField dependencies covered by native form validation', () => {
    const shipmentPageSource = readFileSync(path.join(sourceRoot, 'pages/entry/ShipmentPage.tsx'), 'utf8')

    expect(shipmentPageSource).toMatch(/<SelectField label="到港港口" required/)
    expect(shipmentPageSource).toMatch(/<SelectField label="目标仓库" required/)
    expect(shipmentPageSource).toMatch(/<SelectField\s+label=\{`产品 \$\{index \+ 1\}`\}\s+required/)
  })
})

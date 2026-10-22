import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { readPlatformAppStyles } from './readAppStyles'

export const appStyles = readPlatformAppStyles()

export const sharedShellStyles = readFileSync(resolve(__dirname, '../../../../../trada/design-system/src/styles/shell.css'), 'utf8')

export const sharedComponentStyles = readFileSync(resolve(__dirname, '../../../../../trada/design-system/src/styles/components.css'), 'utf8')

export const sharedFloatingStyles = readFileSync(resolve(__dirname, '../../../../../trada/design-system/src/styles/floating.css'), 'utf8')

export const appSource = readFileSync(resolve(__dirname, '../../src/App.tsx'), 'utf8')

export const loginSource = readFileSync(resolve(__dirname, '../../src/routes/Login.tsx'), 'utf8')

export const changeOwnPasswordPanelSource = readFileSync(resolve(__dirname, '../../src/components/ChangeOwnPasswordPanel.tsx'), 'utf8')

export const idManagerSource = readFileSync(resolve(__dirname, '../../src/routes/IdManager.tsx'), 'utf8')

export const businessPermissionSource = readFileSync(resolve(__dirname, '../../src/routes/BusinessPermissionPanel.tsx'), 'utf8')

export const accountTableSource = readFileSync(resolve(__dirname, '../../src/components/AccountTable.tsx'), 'utf8')

export const permissionDebugSource = readFileSync(resolve(__dirname, '../../src/routes/PermissionDebug.tsx'), 'utf8')

export function cssBlock(source: string, selector: string) {
  const start = source.indexOf(`${selector} {`)
  if (start < 0) throw new Error(`Missing CSS selector: ${selector}`)
  const bodyStart = source.indexOf('{', start) + 1
  const bodyEnd = source.indexOf('}', bodyStart)
  return source.slice(bodyStart, bodyEnd)
}

export function cssDeclaration(block: string, property: string) {
  const match = block.match(new RegExp(`${property.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*:\\s*([^;]+);`))
  if (!match) throw new Error(`Missing CSS declaration: ${property}`)
  return match[1].trim()
}

export function relativeLuminance(hexColor: string) {
  const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hexColor)
  if (!match) throw new Error(`Expected six-digit hex color, received: ${hexColor}`)
  const channels = match.slice(1).map((hex) => Number.parseInt(hex, 16) / 255)
  const linear = channels.map((channel) => (
    channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
  ))
  return linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722
}

export function contrastRatio(first: string, second: string) {
  const firstLuminance = relativeLuminance(first)
  const secondLuminance = relativeLuminance(second)
  const lighter = Math.max(firstLuminance, secondLuminance)
  const darker = Math.min(firstLuminance, secondLuminance)
  return (lighter + 0.05) / (darker + 0.05)
}

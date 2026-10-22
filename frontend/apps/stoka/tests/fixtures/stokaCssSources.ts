import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const appCssPath = resolve(dirname(fileURLToPath(import.meta.url)), '../../src/App.css')

function cssGroupFiles(group: 'trada-redesign' | 'workbench'): string[] {
  const imports = [...readFileSync(appCssPath, 'utf8').matchAll(/@import ['"]([^'"]+)['"];/g)]
  const prefix = `./styles/${group}`
  const files = imports
    .map(([, path]) => path)
    .filter((path) => path === `${prefix}.css` || (path.startsWith(`${prefix}-`) && path.endsWith('.css')))
    .map((path) => resolve(dirname(appCssPath), path))
  if (files.length === 0) throw new Error(`Missing ${group} CSS imports in App.css`)
  return files
}

function readCssGroup(group: 'trada-redesign' | 'workbench'): string {
  return cssGroupFiles(group).map((file) => readFileSync(file, 'utf8')).join('')
}

export function readStokaRedesignCss(): string {
  return readCssGroup('trada-redesign')
}

export function readStokaWorkbenchCss(): string {
  return readCssGroup('workbench')
}

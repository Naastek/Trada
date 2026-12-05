import { readdir, readFile } from 'node:fs/promises'
import { escapeRegExp, lineNumberAt, selectorTargetsClass, splitSelectorList, stripCssComments } from './css-test-utils.mjs'

const repoRoot = new URL('../../../', import.meta.url)
const appSourceRoot = new URL('frontend/apps/', repoRoot)
const integrationsSourceRoot = new URL('frontend/integrations/', repoRoot)
const appManifestUrl = new URL('trada/foundation/shared/src/app-manifest.json', repoRoot)
const sharedUiSourceRoot = new URL('../src/', import.meta.url)
const sharedShellCssUrl = new URL('../src/styles/shell.css', import.meta.url)
const sharedShellSourceUrl = new URL('../src/shell.tsx', import.meta.url)

const shellSelectors = [
  '.brand-block',
  '.mobile-header',
  '.sidebar-footer',
  '.sidebar-navigation',
  '.sidebar-version',
  '.sidebar-switch-cluster',
  '.sidebar-end',
  '.app-shell--sidebar-collapsed',
]

const allowedExistingShellSelectorDefinitions = new Map([
  ['frontend/apps/seal/src/App.css:.brand-block', 1],
  ['frontend/apps/stoka/src/styles/trada-redesign.css:.mobile-header', 1],
])

const migratedDialogRootClasses = [
  'unrecognized-info-dialog',
  'draft-leave-dialog',
  'role-label-dialog',
  'create-account-dialog',
]

const sharedLayoutSpacingSelectors = [
  '.workspace',
  '.workspace-header',
  '.workspace-content',
  '.trada-workspace-tabs__panel',
  '.panel',
  '.panel-heading',
  '.stack',
  '.main-content',
  '.main-area',
]

const retiredOutsideHeadingClasses = [
  'section-title-row',
  'section-heading-row',
  'settings-dashboard-group__header',
  'full-matrix-source-stack__title',
  'signing-section-heading',
]

async function collectFiles(dirUrl, predicate) {
  const entries = await readdir(dirUrl, { withFileTypes: true })
  const files = await Promise.all(
    entries.map((entry) => {
      const entryUrl = new URL(entry.isDirectory() ? `${entry.name}/` : entry.name, dirUrl)
      if (entry.isDirectory()) return collectFiles(entryUrl, predicate)
      if (entry.isFile() && predicate(entry.name)) return [entryUrl]
      return []
    }),
  )
  return files.flat()
}

async function loadRuntimeFrontendApps() {
  const manifest = JSON.parse(await readFile(appManifestUrl, 'utf8'))
  return manifest.apps.filter((app) => app.runtimeEnabled && app.frontend)
}

async function collectAllFrontendProductFiles(predicate) {
  const runtimeFrontendApps = await loadRuntimeFrontendApps()
  const sourceRoots = runtimeFrontendApps
    .flatMap((app) =>
      app.frontend.sourceRoots
        .filter((sourceRoot) => sourceRoot !== 'static')
        .map((sourceRoot) => new URL(`${app.frontend.workspace}/${sourceRoot}/`, repoRoot)),
    )
  const files = await Promise.all([
    ...sourceRoots.map((sourceRoot) => collectFiles(sourceRoot, predicate)),
    collectFiles(integrationsSourceRoot, predicate),
  ])

  return files.flat()
}

async function collectAppSrcFiles(predicate) {
  return collectAllFrontendProductFiles(predicate)
}

async function collectRuntimeEnabledFrontendFiles(predicate) {
  const manifest = JSON.parse(await readFile(appManifestUrl, 'utf8'))
  const runtimeFrontendApps = manifest.apps.filter((app) => app.runtimeEnabled && app.frontend)
  const sourceRoots = runtimeFrontendApps
    .flatMap((app) => app.frontend.sourceRoots.map((sourceRoot) => new URL(`${app.frontend.workspace}/${sourceRoot}/`, repoRoot)))
  const entryFiles = runtimeFrontendApps
    .map((app) => new URL(`${app.frontend.workspace}/index.html`, repoRoot))
    .filter((fileUrl) => predicate(fileUrl.pathname.split('/').at(-1)))

  const files = await Promise.all([
    ...sourceRoots.map((sourceRoot) => collectFiles(sourceRoot, predicate)),
    collectFiles(integrationsSourceRoot, predicate),
    collectFiles(sharedUiSourceRoot, predicate),
  ])

  return [...files.flat(), ...entryFiles]
}

function repoPath(fileUrl) {
  return fileUrl.pathname.replace(repoRoot.pathname, '')
}

function countOccurrences(source, value) {
  return source.split(value).length - 1
}

function selectorTargetsAnyClass(selectorPrelude, classSelectors) {
  return splitSelectorList(selectorPrelude).some((selector) =>
    classSelectors.some((classSelector) => selectorTargetsClass(selector, classSelector)),
  )
}

function isSpacingDeclaration(property) {
  const normalized = property.toLowerCase()

  return (
    normalized === 'gap' ||
    normalized === 'row-gap' ||
    normalized === 'column-gap' ||
    normalized === 'margin' ||
    normalized.startsWith('margin-') ||
    normalized === 'padding' ||
    normalized.startsWith('padding-')
  )
}

function collectRuleSpacingDeclarations(source, rule) {
  const declarations = []
  const declarationPattern = /(^|[;\n])\s*([-\w]+)\s*:/g

  for (const match of rule.body.matchAll(declarationPattern)) {
    const property = match[2]
    if (property.startsWith('--') || !isSpacingDeclaration(property)) continue

    const propertyIndex = rule.bodyStart + match.index + match[0].lastIndexOf(property)
    declarations.push({
      line: lineNumberAt(source, propertyIndex),
      property,
    })
  }

  return declarations
}

function collectTopLevelSelectorDefinitions(source, selectors) {
  const matches = []
  const wanted = new Set(selectors)
  const lines = stripCssComments(source).split('\n')
  let depth = 0
  let pendingSelector = ''
  let pendingLine = 0

  for (const [index, line] of lines.entries()) {
    const lineNumber = index + 1
    const trimmed = line.trim()

    if (depth === 0 && trimmed && !trimmed.startsWith('}')) {
      if (!pendingSelector) pendingLine = lineNumber

      const openIndex = line.indexOf('{')
      if (openIndex >= 0) {
        const prelude = `${pendingSelector} ${line.slice(0, openIndex).trim()}`.trim()
        if (prelude && !prelude.startsWith('@')) {
          for (const selector of prelude.split(',').map((part) => part.trim())) {
            if (wanted.has(selector)) {
              matches.push({ selector, line: pendingLine })
            }
          }
        }
        pendingSelector = ''
      } else {
        pendingSelector = `${pendingSelector} ${trimmed}`.trim()
      }
    }

    depth += countOccurrences(line, '{') - countOccurrences(line, '}')
    if (depth < 0) depth = 0
  }

  return matches
}

function formatList(items) {
  return items.length > 0 ? `\n${items.join('\n')}` : ''
}

function collectJsxOpeningTags(source, tagName) {
  const tags = []
  const tagPattern = new RegExp(`<${escapeRegExp(tagName)}(?=[\\s>/])`, 'g')
  let match

  while ((match = tagPattern.exec(source))) {
    const start = match.index
    let braceDepth = 0
    let quote = null

    for (let index = tagPattern.lastIndex; index < source.length; index += 1) {
      const character = source[index]

      if (quote) {
        if (character === '\\') {
          index += 1
          continue
        }
        if (character === quote) quote = null
        continue
      }

      if (character === '"' || character === "'" || character === '`') {
        quote = character
        continue
      }

      if (character === '{') {
        braceDepth += 1
        continue
      }

      if (character === '}' && braceDepth > 0) {
        braceDepth -= 1
        continue
      }

      if (character === '>' && braceDepth === 0) {
        tags.push({
          line: lineNumberAt(source, start),
          source: source.slice(start, index + 1),
        })
        tagPattern.lastIndex = index + 1
        break
      }
    }
  }

  return tags
}

function stripJsxExpressionContents(source) {
  let output = ''
  let braceDepth = 0
  let quote = null

  for (let index = 0; index < source.length; index += 1) {
    const character = source[index]

    if (braceDepth === 0) {
      if (character === '{') {
        braceDepth = 1
        output += character
        continue
      }

      output += character
      continue
    }

    if (quote) {
      if (character === '\\') {
        output += ' '
        index += 1
        if (index < source.length) output += source[index] === '\n' ? '\n' : ' '
        continue
      }

      if (character === quote) quote = null
      output += character === '\n' ? '\n' : ' '
      continue
    }

    if (character === '"' || character === "'" || character === '`') {
      quote = character
      output += ' '
      continue
    }

    if (character === '{') {
      braceDepth += 1
      output += ' '
      continue
    }

    if (character === '}') {
      braceDepth -= 1
      output += braceDepth === 0 ? character : ' '
      continue
    }

    output += character === '\n' ? '\n' : ' '
  }

  return output
}

function hasJsxProp(openingTag, propName) {
  const topLevelProps = stripJsxExpressionContents(openingTag)
  return new RegExp(`(^|[\\s<])${escapeRegExp(propName)}(?=\\s*(?:=|[\\s/>]))`).test(topLevelProps)
}

export { repoRoot, appSourceRoot, integrationsSourceRoot, appManifestUrl, sharedUiSourceRoot, sharedShellCssUrl, sharedShellSourceUrl, shellSelectors, allowedExistingShellSelectorDefinitions, migratedDialogRootClasses, sharedLayoutSpacingSelectors, retiredOutsideHeadingClasses, loadRuntimeFrontendApps, collectFiles, collectAllFrontendProductFiles, collectAppSrcFiles, collectRuntimeEnabledFrontendFiles, repoPath, countOccurrences, selectorTargetsAnyClass, collectRuleSpacingDeclarations, collectTopLevelSelectorDefinitions, formatList, collectJsxOpeningTags, hasJsxProp }

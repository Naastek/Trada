import { readFileSync } from 'node:fs'

// Read the same stylesheet dependency graph the browser consumes. Keep existing
// assertions on rules intact when a compatibility entry delegates to smaller files.
export function readCssBundle(url, ancestors = new Set()) {
  if (ancestors.has(url.href)) throw new Error(`CSS import cycle: ${url.href}`)
  const next = new Set([...ancestors, url.href])
  return readFileSync(url, 'utf8').replace(/@import\s+["'](\.[^"']+)["'];/g, (statement, relative) =>
    `${statement}\n${readCssBundle(new URL(relative, url), next)}`)
}

export function stripCssComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ''))
}

export function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function lineNumberAt(source, index) {
  return source.slice(0, index).split('\n').length
}

export function splitSelectorList(selectorPrelude) {
  const selectors = []
  let current = ''
  let depth = 0

  for (const character of selectorPrelude) {
    if (character === '(' || character === '[') depth += 1
    if ((character === ')' || character === ']') && depth > 0) depth -= 1

    if (character === ',' && depth === 0) {
      selectors.push(current.trim())
      current = ''
      continue
    }

    current += character
  }

  if (current.trim()) selectors.push(current.trim())
  return selectors
}

export function selectorTargetsClass(selector, classSelector) {
  const className = classSelector.slice(1)
  return new RegExp(`(^|[^\\w-])\\.${escapeRegExp(className)}(?![\\w-])`).test(selector)
}

export function collectCssRules(source) {
  const css = stripCssComments(source)
  const rules = []
  const stack = []
  let lastBoundary = 0

  for (let index = 0; index < css.length; index += 1) {
    const character = css[index]

    if (character === '{') {
      const rawPrelude = css.slice(lastBoundary, index)
      const prelude = rawPrelude.trim()
      const firstNonWhitespace = rawPrelude.search(/\S/)
      const preludeStart = firstNonWhitespace >= 0 ? lastBoundary + firstNonWhitespace : index

      stack.push({
        atRules: stack
          .filter((entry) => !entry.isStyleRule)
          .map((entry) => entry.selector.replace(/\s+/g, ' ')),
        bodyStart: index + 1,
        isStyleRule: Boolean(prelude) && !prelude.startsWith('@'),
        line: lineNumberAt(css, preludeStart),
        selector: prelude,
      })
      lastBoundary = index + 1
      continue
    }

    // A statement at-rule (`@import "./x.css";`) opens no block. Treat its
    // terminator as a boundary so it cannot leak into the next selector prelude.
    if (character === ';' && !stack.some((entry) => entry.isStyleRule)) {
      lastBoundary = index + 1
      continue
    }

    if (character === '}') {
      const rule = stack.pop()

      if (rule?.isStyleRule) {
        rules.push({
          atRules: rule.atRules,
          body: css.slice(rule.bodyStart, index),
          bodyStart: rule.bodyStart,
          line: rule.line,
          selector: rule.selector.replace(/\s+/g, ' '),
        })
      }

      lastBoundary = index + 1
    }
  }

  return rules
}

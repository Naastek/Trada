export type InteractionPatternName =
  | 'dialog'
  | 'menu'
  | 'combobox'
  | 'listbox'
  | 'tabs'
  | 'radiogroup'
  | 'tooltip'

export interface PatternViolation {
  rule: string
  message: string
  element?: Element | null
}

export interface PatternCheckOptions {
  /** Optional trigger element associated with a combobox/tooltip/menu/dialog. */
  trigger?: HTMLElement | null
  /** Run interactive keyboard probes (Arrow/Home/End/Tab) directly against the live DOM. Default false. */
  probeKeyboard?: boolean
  /** Require modal dialog semantics (`aria-modal="true"`). Default true for `dialog`. */
  modal?: boolean
}

export interface PatternCheckResult {
  pattern: InteractionPatternName
  passed: boolean
  checkedRules: string[]
  violations: PatternViolation[]
}

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',')

function hasAccessibleName(element: Element): boolean {
  const ariaLabel = element.getAttribute('aria-label')?.trim()
  if (ariaLabel) return true
  const labelledBy = element.getAttribute('aria-labelledby')?.trim()
  if (labelledBy) {
    const doc = element.ownerDocument
    const ids = labelledBy.split(/\s+/).filter(Boolean)
    if (ids.some((id) => Boolean(doc?.getElementById(id)?.textContent?.trim()))) {
      return true
    }
  }
  if (element instanceof HTMLElement && element.title?.trim()) return true
  const text = element.textContent?.trim()
  return Boolean(text && (
    element.tagName === 'BUTTON'
    || element.tagName === 'A'
    || element.getAttribute('role') === 'option'
    || element.getAttribute('role') === 'menuitem'
    || element.getAttribute('role') === 'menuitemradio'
    || element.getAttribute('role') === 'menuitemcheckbox'
    || element.getAttribute('role') === 'tab'
    || element.getAttribute('role') === 'radio'
    || element.getAttribute('role') === 'tooltip'
  ))
}

function isEnabledElement(element: Element): boolean {
  if (!(element instanceof HTMLElement)) return false
  if (element.hidden || element.getAttribute('aria-hidden') === 'true') return false
  if (element.getAttribute('aria-disabled') === 'true') return false
  if ('disabled' in element && Boolean((element as HTMLButtonElement).disabled)) return false
  if (element.closest('[hidden],[inert],[aria-hidden="true"]')) return false
  return true
}

function dispatchKey(target: EventTarget, key: string, init: KeyboardEventInit = {}) {
  const doc = target instanceof Element ? target.ownerDocument : (typeof document !== 'undefined' ? document : null)
  const EventCtor = doc?.defaultView?.KeyboardEvent ?? KeyboardEvent
  target.dispatchEvent(new EventCtor('keydown', { key, bubbles: true, cancelable: true, ...init }))
}

function checkDialogPattern(root: Element, options: PatternCheckOptions): PatternCheckResult {
  const checkedRules: string[] = []
  const violations: PatternViolation[] = []
  const dialog = root.getAttribute('role') === 'dialog' ? root : root.querySelector('[role="dialog"]')

  checkedRules.push('dialog.role')
  if (!dialog) {
    violations.push({ rule: 'dialog.role', message: 'Expected an element with role="dialog".', element: root })
    return { pattern: 'dialog', passed: false, checkedRules, violations }
  }

  checkedRules.push('dialog.accessible-name')
  if (!hasAccessibleName(dialog)) {
    violations.push({ rule: 'dialog.accessible-name', message: 'Dialog must have an accessible name via aria-label or aria-labelledby.', element: dialog })
  }

  if (options.modal !== false) {
    checkedRules.push('dialog.aria-modal')
    if (dialog.getAttribute('aria-modal') !== 'true') {
      violations.push({ rule: 'dialog.aria-modal', message: 'Modal dialog must declare aria-modal="true".', element: dialog })
    }
  }

  checkedRules.push('dialog.focusable')
  const focusableChildren = Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(isEnabledElement)
  const dialogFocusable = dialog instanceof HTMLElement && dialog.hasAttribute('tabindex')
  if (!dialogFocusable && focusableChildren.length === 0) {
    violations.push({ rule: 'dialog.focusable', message: 'Dialog must be focusable (tabindex) or contain at least one focusable control.', element: dialog })
  }

  if (options.probeKeyboard && focusableChildren.length >= 2) {
    checkedRules.push('dialog.tab-wrap')
    const first = focusableChildren[0]
    const last = focusableChildren[focusableChildren.length - 1]
    last.focus()
    dispatchKey(last, 'Tab')
    if (dialog.ownerDocument.activeElement !== first) {
      violations.push({ rule: 'dialog.tab-wrap', message: 'Pressing Tab on the last focusable dialog control should wrap focus to the first control.', element: last })
    }
  }

  return { pattern: 'dialog', passed: violations.length === 0, checkedRules, violations }
}

function checkMenuPattern(root: Element, options: PatternCheckOptions): PatternCheckResult {
  const checkedRules: string[] = []
  const violations: PatternViolation[] = []
  const menu = root.getAttribute('role') === 'menu' ? root : root.querySelector('[role="menu"]')

  checkedRules.push('menu.role')
  if (!menu) {
    violations.push({ rule: 'menu.role', message: 'Expected an element with role="menu".', element: root })
    return { pattern: 'menu', passed: false, checkedRules, violations }
  }

  checkedRules.push('menu.accessible-name')
  if (!hasAccessibleName(menu)) {
    violations.push({ rule: 'menu.accessible-name', message: 'Menu must have an accessible name via aria-label or aria-labelledby.', element: menu })
  }

  checkedRules.push('menu.items')
  const items = Array.from(menu.querySelectorAll<HTMLElement>('[role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"]'))
  if (items.length === 0) {
    violations.push({ rule: 'menu.items', message: 'Menu must contain at least one menuitem/menuitemradio/menuitemcheckbox.', element: menu })
  }

  checkedRules.push('menu.item-names')
  for (const item of items) {
    if (!hasAccessibleName(item)) {
      violations.push({ rule: 'menu.item-names', message: 'Every menu item must have an accessible name.', element: item })
    }
  }

  const enabledItems = items.filter(isEnabledElement)
  if (options.probeKeyboard && enabledItems.length >= 2) {
    checkedRules.push('menu.arrow-navigation')
    enabledItems[0].focus()
    dispatchKey(enabledItems[0], 'ArrowDown')
    if (menu.ownerDocument.activeElement !== enabledItems[1]) {
      violations.push({ rule: 'menu.arrow-navigation', message: 'ArrowDown in menu should move focus to the next enabled menuitem.', element: enabledItems[0] })
    }
    dispatchKey(enabledItems[1], 'End')
    if (menu.ownerDocument.activeElement !== enabledItems[enabledItems.length - 1]) {
      violations.push({ rule: 'menu.arrow-navigation', message: 'End in menu should move focus to the last enabled menuitem.', element: enabledItems[1] })
    }
    dispatchKey(enabledItems[enabledItems.length - 1], 'Home')
    if (menu.ownerDocument.activeElement !== enabledItems[0]) {
      violations.push({ rule: 'menu.arrow-navigation', message: 'Home in menu should move focus to the first enabled menuitem.', element: enabledItems[enabledItems.length - 1] })
    }
  }

  return { pattern: 'menu', passed: violations.length === 0, checkedRules, violations }
}

function checkComboboxPattern(root: Element, options: PatternCheckOptions): PatternCheckResult {
  const checkedRules: string[] = []
  const violations: PatternViolation[] = []
  const combobox = options.trigger
    ?? (root.getAttribute('role') === 'combobox' ? root : root.querySelector('[role="combobox"]'))

  checkedRules.push('combobox.role')
  if (!combobox) {
    violations.push({ rule: 'combobox.role', message: 'Expected an element with role="combobox".', element: root })
    return { pattern: 'combobox', passed: false, checkedRules, violations }
  }

  checkedRules.push('combobox.accessible-name')
  if (!hasAccessibleName(combobox)) {
    violations.push({ rule: 'combobox.accessible-name', message: 'Combobox must expose an accessible name.', element: combobox })
  }

  checkedRules.push('combobox.aria-expanded')
  const expanded = combobox.getAttribute('aria-expanded')
  if (expanded !== 'true' && expanded !== 'false') {
    violations.push({ rule: 'combobox.aria-expanded', message: 'Combobox must declare aria-expanded="true" or "false".', element: combobox })
  }

  checkedRules.push('combobox.aria-haspopup')
  if (!combobox.getAttribute('aria-haspopup')) {
    violations.push({ rule: 'combobox.aria-haspopup', message: 'Combobox must declare aria-haspopup.', element: combobox })
  }

  if (expanded === 'true') {
    checkedRules.push('combobox.aria-controls')
    const controlsId = combobox.getAttribute('aria-controls')
    const controlled = controlsId ? combobox.ownerDocument.getElementById(controlsId) : null
    if (!controlsId || !controlled) {
      violations.push({ rule: 'combobox.aria-controls', message: 'Expanded combobox must point aria-controls to a mounted popup element.', element: combobox })
    }
  }

  return { pattern: 'combobox', passed: violations.length === 0, checkedRules, violations }
}

function checkListboxPattern(root: Element, options: PatternCheckOptions): PatternCheckResult {
  const checkedRules: string[] = []
  const violations: PatternViolation[] = []
  const listbox = root.getAttribute('role') === 'listbox' ? root : root.querySelector('[role="listbox"]')

  checkedRules.push('listbox.role')
  if (!listbox) {
    violations.push({ rule: 'listbox.role', message: 'Expected an element with role="listbox".', element: root })
    return { pattern: 'listbox', passed: false, checkedRules, violations }
  }

  checkedRules.push('listbox.accessible-name')
  if (!hasAccessibleName(listbox)) {
    violations.push({ rule: 'listbox.accessible-name', message: 'Listbox must expose an accessible name.', element: listbox })
  }

  checkedRules.push('listbox.options')
  const optionNodes = Array.from(listbox.querySelectorAll<HTMLElement>('[role="option"]'))
  if (optionNodes.length === 0) {
    violations.push({ rule: 'listbox.options', message: 'Listbox must contain at least one [role="option"].', element: listbox })
  }

  checkedRules.push('listbox.aria-selected')
  for (const option of optionNodes) {
    const selected = option.getAttribute('aria-selected')
    if (selected !== 'true' && selected !== 'false') {
      violations.push({ rule: 'listbox.aria-selected', message: 'Each listbox option must declare aria-selected="true" or "false".', element: option })
    }
  }

  const enabledOptions = optionNodes.filter(isEnabledElement)
  if (options.probeKeyboard && enabledOptions.length >= 2) {
    checkedRules.push('listbox.arrow-navigation')
    enabledOptions[0].focus()
    dispatchKey(enabledOptions[0], 'ArrowDown')
    if (listbox.ownerDocument.activeElement !== enabledOptions[1]) {
      violations.push({ rule: 'listbox.arrow-navigation', message: 'ArrowDown in listbox should move focus to the next enabled option.', element: enabledOptions[0] })
    }
  }

  return { pattern: 'listbox', passed: violations.length === 0, checkedRules, violations }
}

function checkTabsPattern(root: Element, options: PatternCheckOptions): PatternCheckResult {
  const checkedRules: string[] = []
  const violations: PatternViolation[] = []
  const tablist = root.getAttribute('role') === 'tablist' ? root : root.querySelector('[role="tablist"]')

  checkedRules.push('tabs.role')
  if (!tablist) {
    violations.push({ rule: 'tabs.role', message: 'Expected an element with role="tablist".', element: root })
    return { pattern: 'tabs', passed: false, checkedRules, violations }
  }

  checkedRules.push('tabs.items')
  const tabs = Array.from(tablist.querySelectorAll<HTMLElement>('[role="tab"]'))
  if (tabs.length === 0) {
    violations.push({ rule: 'tabs.items', message: 'Tablist must contain at least one [role="tab"].', element: tablist })
  }

  checkedRules.push('tabs.selection')
  const selectedTabs = tabs.filter((tab) => tab.getAttribute('aria-selected') === 'true')
  if (tabs.length > 0 && selectedTabs.length !== 1) {
    violations.push({ rule: 'tabs.selection', message: `Tablist should have exactly 1 selected tab (found ${selectedTabs.length}).`, element: tablist })
  }

  checkedRules.push('tabs.roving-tabindex')
  const tabStopTabs = tabs.filter((tab) => tab.tabIndex === 0)
  if (tabs.length > 0 && tabStopTabs.length !== 1) {
    violations.push({ rule: 'tabs.roving-tabindex', message: `Tablist should maintain a single roving tabindex="0" tab (found ${tabStopTabs.length}).`, element: tablist })
  }

  const enabledTabs = tabs.filter(isEnabledElement)
  if (options.probeKeyboard && enabledTabs.length >= 2) {
    checkedRules.push('tabs.arrow-navigation')
    enabledTabs[0].focus()
    dispatchKey(enabledTabs[0], 'ArrowRight')
    if (tablist.ownerDocument.activeElement !== enabledTabs[1]) {
      violations.push({ rule: 'tabs.arrow-navigation', message: 'ArrowRight in tablist should move focus to the next enabled tab.', element: enabledTabs[0] })
    }
  }

  return { pattern: 'tabs', passed: violations.length === 0, checkedRules, violations }
}

function checkRadioGroupPattern(root: Element, options: PatternCheckOptions): PatternCheckResult {
  const checkedRules: string[] = []
  const violations: PatternViolation[] = []
  const group = root.getAttribute('role') === 'radiogroup' ? root : root.querySelector('[role="radiogroup"]')

  checkedRules.push('radiogroup.role')
  if (!group) {
    violations.push({ rule: 'radiogroup.role', message: 'Expected an element with role="radiogroup".', element: root })
    return { pattern: 'radiogroup', passed: false, checkedRules, violations }
  }

  checkedRules.push('radiogroup.accessible-name')
  if (!hasAccessibleName(group)) {
    violations.push({ rule: 'radiogroup.accessible-name', message: 'RadioGroup must expose an accessible name.', element: group })
  }

  checkedRules.push('radiogroup.radios')
  const radios = Array.from(group.querySelectorAll<HTMLElement>('[role="radio"]'))
  if (radios.length === 0) {
    violations.push({ rule: 'radiogroup.radios', message: 'RadioGroup must contain at least one [role="radio"].', element: group })
  }

  checkedRules.push('radiogroup.aria-checked')
  for (const radio of radios) {
    const checked = radio.getAttribute('aria-checked')
    if (checked !== 'true' && checked !== 'false') {
      violations.push({ rule: 'radiogroup.aria-checked', message: 'Each radio must declare aria-checked="true" or "false".', element: radio })
    }
  }

  const enabledRadios = radios.filter(isEnabledElement)
  if (options.probeKeyboard && enabledRadios.length >= 2) {
    checkedRules.push('radiogroup.arrow-navigation')
    enabledRadios[0].focus()
    dispatchKey(enabledRadios[0], 'ArrowDown')
    if (group.ownerDocument.activeElement !== enabledRadios[1]) {
      violations.push({ rule: 'radiogroup.arrow-navigation', message: 'ArrowDown in radiogroup should move focus to the next enabled radio.', element: enabledRadios[0] })
    }
  }

  return { pattern: 'radiogroup', passed: violations.length === 0, checkedRules, violations }
}

function checkTooltipPattern(root: Element, options: PatternCheckOptions): PatternCheckResult {
  const checkedRules: string[] = []
  const violations: PatternViolation[] = []
  const tooltip = root.getAttribute('role') === 'tooltip' ? root : root.querySelector('[role="tooltip"]')

  checkedRules.push('tooltip.role')
  if (!tooltip) {
    violations.push({ rule: 'tooltip.role', message: 'Expected an element with role="tooltip".', element: root })
    return { pattern: 'tooltip', passed: false, checkedRules, violations }
  }

  checkedRules.push('tooltip.content')
  if (!tooltip.textContent?.trim()) {
    violations.push({ rule: 'tooltip.content', message: 'Tooltip must contain readable text content.', element: tooltip })
  }

  if (options.trigger) {
    checkedRules.push('tooltip.aria-describedby')
    const describedBy = options.trigger.getAttribute('aria-describedby')?.split(/\s+/) ?? []
    if (!tooltip.id || !describedBy.includes(tooltip.id)) {
      violations.push({ rule: 'tooltip.aria-describedby', message: 'Tooltip trigger should reference the open tooltip id via aria-describedby.', element: options.trigger })
    }
  }

  return { pattern: 'tooltip', passed: violations.length === 0, checkedRules, violations }
}

/**
 * Inspect a rendered DOM subtree against WAI-ARIA and `@trada/ui` keyboard/focus contracts.
 * Intended for component tests and local accessibility verification.
 */
export function checkPattern(
  root: Element,
  pattern: InteractionPatternName,
  options: PatternCheckOptions = {},
): PatternCheckResult {
  switch (pattern) {
    case 'dialog':
      return checkDialogPattern(root, options)
    case 'menu':
      return checkMenuPattern(root, options)
    case 'combobox':
      return checkComboboxPattern(root, options)
    case 'listbox':
      return checkListboxPattern(root, options)
    case 'tabs':
      return checkTabsPattern(root, options)
    case 'radiogroup':
      return checkRadioGroupPattern(root, options)
    case 'tooltip':
      return checkTooltipPattern(root, options)
  }
}

export function assertPattern(
  root: Element,
  pattern: InteractionPatternName,
  options: PatternCheckOptions = {},
): PatternCheckResult {
  const result = checkPattern(root, pattern, options)
  if (!result.passed) {
    const details = result.violations.map((item) => `- [${item.rule}] ${item.message}`).join('\n')
    throw new Error(`Pattern "${pattern}" failed with ${result.violations.length} violation(s):\n${details}`)
  }
  return result
}

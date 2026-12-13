import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import test from 'node:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { JSDOM } from 'jsdom'
import { tsImport } from 'tsx/esm/api'
import { collectCssRules, splitSelectorList } from './css-test-utils.mjs'

const { Button, IconButton, TextAction } = await tsImport('../src/controls.tsx', import.meta.url)
const { RowActions, TableActions } = await tsImport('../src/layout.tsx', import.meta.url)
const { StatusBadge, MicroStatus } = await tsImport('../src/states.tsx', import.meta.url)
const { DocumentTabsBar, WorkspaceTabsPage } = await tsImport('../src/workspaceTabs.tsx', import.meta.url)
const { CharWaveCanvas, createCharWave, createRimTraceController, useRimTrace } = await tsImport('../src/motion.tsx', import.meta.url)

const h = React.createElement
const render = (element) => new JSDOM(renderToStaticMarkup(element)).window.document
const readCss = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8')
const declarations = (rule) => Object.fromEntries(
  rule.body.split(';').map((part) => {
    const i = part.indexOf(':')
    return i < 0 ? null : [part.slice(0, i).trim(), part.slice(i + 1).trim()]
  }).filter(Boolean),
)

test('v9 five-tier buttons render distinct normal subtle danger vs confirm solid danger, muted text action and danger icon button', () => {
  const doc = render(h('div', null,
    h(Button, { variant: 'primary' }, '保存'),
    h(Button, { variant: 'secondary' }, '取消'),
    h(Button, { variant: 'danger-subtle' }, '删除草稿'),
    h(Button, { variant: 'danger' }, '确认删除'),
    h(TextAction, { muted: true }, '详情'),
    h(TextAction, { danger: true }, '移除'),
    h(IconButton, { label: '删除', danger: true, icon: h('span', null, 'x') }),
    h(RowActions, { revealOnHover: true }, h(TextAction, null, '编辑')),
    h(TableActions, { alwaysVisible: true }, h(TextAction, null, '处理')),
  ))
  assert.ok(doc.querySelector('button.primary-button'))
  assert.ok(doc.querySelector('button.secondary-button'))
  assert.ok(doc.querySelector('button.danger-subtle-button'))
  assert.ok(doc.querySelector('button.danger-button'))
  assert.ok(doc.querySelector('button.text-action.text-action--muted'))
  assert.ok(doc.querySelector('button.text-action.text-action--danger'))
  assert.ok(doc.querySelector('button.icon-button.icon-button--light.icon-button--danger'))
  assert.ok(doc.querySelector('.row-actions.row-actions--hover'))
  assert.ok(doc.querySelector('.table-actions.table-actions--always'))
})

test('v9 multi-document DocumentTabsBar and WorkspaceTabsPage document mode render pinned, closable, dirty dot and add button', () => {
  const options = [
    { value: 'ledger', label: '主台账', pinned: true },
    { value: 'draft-1', label: '新建合同草稿', closable: true, dirty: true },
  ]
  const doc = render(h(DocumentTabsBar, {
    label: '单据标签',
    options,
    value: 'draft-1',
    onChange: () => {},
    onCloseTab: () => {},
    onAddTab: () => {},
  }))
  assert.ok(doc.querySelector('.trada-workspace-tabs__bar--document'))
  assert.ok(doc.querySelector('.trada-workspace-tabs__pin'))
  assert.ok(doc.querySelector('.trada-workspace-tabs__dirty'))
  assert.equal(doc.querySelectorAll('.trada-workspace-tabs__close').length, 1)
  assert.ok(doc.querySelector('.trada-workspace-tabs__add'))

  const pageDoc = render(h(WorkspaceTabsPage, {
    title: '合同台账',
    label: '单据标签',
    variant: 'document',
    options,
    value: 'ledger',
    onChange: () => {},
    onCloseTab: () => {},
    onAddTab: () => {},
  }, h('div', null, 'body')))
  assert.ok(pageDoc.querySelector('.trada-workspace-tabs__bar--document'))
})

test('v9 SidebarFolioGroup uses symmetric outer margin and balanced padding (#369)', () => {
  const rules = collectCssRules(readCss('../src/styles/shell.css'))
  const folioRule = rules.find((r) => splitSelectorList(r.selector).includes('.sidebar-folio-group'))
  assert.ok(folioRule)
  const decls = declarations(folioRule)
  assert.equal(decls.margin, '0')
  assert.equal(decls.padding, '6px 6px 8px')
})

test('v9 portal ambient primitives export CharWaveCanvas, createCharWave, createRimTraceController and hairline specular CSS', () => {
  assert.equal(typeof CharWaveCanvas, 'function')
  assert.equal(typeof createCharWave, 'function')
  assert.equal(typeof createRimTraceController, 'function')
  assert.equal(typeof useRimTrace, 'function')

  const canvasDoc = render(h(CharWaveCanvas, { mode: 'flow', scheme: 'light' }))
  const canvas = canvasDoc.querySelector('canvas.trada-charwave-canvas')
  assert.ok(canvas)
  assert.equal(canvas.getAttribute('aria-hidden'), 'true')

  const motionCss = readCss('../src/motion.css')
  assert.match(motionCss, /\.trada-specular-card::before[\s\S]*content:\s*none\s*!important/)
  assert.match(motionCss, /min-resolution:\s*2dppx[\s\S]*padding:\s*0\.5px/)
  assert.doesNotMatch(motionCss, /\.trada-motion-surface--panel[\s\S]*trada-motion-dialog-enter/)
  assert.ok(MicroStatus && StatusBadge)
})

test('light-tint borderless secondary buttons and tactile step surface horizontal/document tabs (scheme 07)', () => {
  const inputsCss = readCss('../src/styles/inputs.css')
  const inputRules = collectCssRules(inputsCss)
  const secondaryRule = inputRules.find((r) => splitSelectorList(r.selector).includes('.secondary-button') && declarations(r).background)
  assert.ok(secondaryRule)
  assert.equal(declarations(secondaryRule)['border-color'], 'transparent')

  const tabsCss = readCss('../src/styles/workspaceTabs.css')
  assert.doesNotMatch(tabsCss, /\.trada-workspace-tabs__pill/)
  assert.doesNotMatch(tabsCss, /trada-wtabs-slide-/)
  assert.doesNotMatch(tabsCss, /inset 0 2px 0/)
  assert.doesNotMatch(tabsCss, /inset 0 -2px 0/)
  assert.doesNotMatch(tabsCss, /:root\[data-theme-scheme="dark"\]\s+\.trada-workspace-tabs__bar--document/)
  assert.doesNotMatch(tabsCss, /:root\[data-theme-scheme="dark"\]\s+\.trada-workspace-tabs__doc-item/)
  const tabsRules = collectCssRules(tabsCss)
  const indicatorRule = tabsRules.find((r) => splitSelectorList(r.selector).includes('.trada-workspace-tabs__indicator'))
  assert.ok(indicatorRule)
  assert.equal(declarations(indicatorRule).display, 'none')
  const docBarRule = tabsRules.find((r) => splitSelectorList(r.selector).includes('.trada-workspace-tabs__bar--document'))
  assert.ok(docBarRule)
  assert.equal(declarations(docBarRule).padding, '8px var(--page-padding-x) 0')
  assert.equal(declarations(docBarRule).background, 'var(--color-app-bg)')
  const docItemRule = tabsRules.find((r) => splitSelectorList(r.selector).includes('.trada-workspace-tabs__doc-item'))
  assert.ok(docItemRule)
  assert.equal(declarations(docItemRule).background, 'var(--color-tab-inactive-bg)')
  assert.equal(declarations(docItemRule)['box-shadow'], 'var(--input-inset-shadow)')
  const docActiveRule = tabsRules.find((r) => splitSelectorList(r.selector).includes('.trada-workspace-tabs__doc-item--active'))
  assert.ok(docActiveRule)
  assert.equal(declarations(docActiveRule).background, 'var(--color-surface)')
  assert.equal(declarations(docActiveRule)['border-color'], 'var(--color-border-hairline)')
  assert.equal(declarations(docActiveRule)['box-shadow'], 'var(--surface-rim-light), var(--shadow-tab-active)')
  const viewTabActiveRule = tabsRules.find((r) => r.selector.includes('.trada-workspace-tabs__tab:not(.trada-workspace-tabs__tab--document)[aria-selected="true"]'))
  assert.ok(viewTabActiveRule)
  assert.equal(declarations(viewTabActiveRule).background, 'var(--color-surface)')
  assert.equal(declarations(viewTabActiveRule)['border-color'], 'var(--color-border-hairline)')
  assert.equal(declarations(viewTabActiveRule)['box-shadow'], 'var(--surface-rim-light), var(--shadow-tab-active)')
  const panelRule = tabsRules.find((r) => splitSelectorList(r.selector).includes('.trada-workspace-tabs__panel'))
  assert.ok(panelRule)
  assert.equal(declarations(panelRule)['overflow-x'], 'clip')
  const scrollRule = tabsRules.find((r) => splitSelectorList(r.selector).includes('.trada-workspace-tabs__scroll'))
  assert.ok(scrollRule)
  assert.equal(declarations(scrollRule).flex, '1 1 auto')
  assert.equal(declarations(scrollRule)['min-width'], '0')
  assert.equal(declarations(scrollRule).overflow, 'hidden')
  const actionsRule = tabsRules.find((r) => splitSelectorList(r.selector).includes('.trada-workspace-tabs__actions'))
  assert.ok(actionsRule)
  assert.equal(declarations(actionsRule)['flex-wrap'], 'nowrap')
  assert.match(declarations(actionsRule)['border-left'] ?? '', /1px solid/)

  const portalDoc = render(h(DocumentTabsBar, {
    label: '单据操作槽',
    options: [{ value: 'list', label: '列表', pinned: true }],
    value: 'list',
    onChange: () => {},
    actionsRef: () => {},
  }))
  assert.ok(portalDoc.querySelector('.trada-workspace-tabs__actions'))

  const docTabsDoc = render(h(DocumentTabsBar, {
    label: '报销批次',
    options: [
      { value: 'batch-1', label: '2026-11-18 13:15', closable: true },
      { value: 'batch-2', label: '2026-11-19 09:00', closable: true, dirty: true },
    ],
    value: 'batch-1',
    onChange: () => {},
    onCloseTab: () => {},
    onAddTab: () => {},
  }))
  assert.ok(docTabsDoc.querySelector('.trada-workspace-tabs__doc-item--active'))

  const viewTabsDoc = render(h(WorkspaceTabsPage, {
    title: '计划分析',
    label: '视图',
    options: [
      { value: 'customer', label: '客户分析' },
      { value: 'product', label: '产品分析' },
    ],
    value: 'customer',
    onChange: () => {},
  }, h('div', null, 'content')))
  assert.equal(viewTabsDoc.querySelector('.trada-workspace-tabs__pill'), null)
  assert.ok(viewTabsDoc.querySelector('.trada-workspace-tabs__tab--active'))
})

test('WorkspaceTabsPage and ContentRefreshTransition emit directional horizontal classes on forward/backward switches', async () => {
  const { createRoot } = await import('react-dom/client')
  const { act } = await import('react')
  const { ContentRefreshTransition } = await tsImport('../src/motion.tsx', import.meta.url)

  const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'http://localhost', pretendToBeVisual: true })
  globalThis.window = dom.window
  globalThis.document = dom.window.document
  globalThis.HTMLElement = dom.window.HTMLElement
  globalThis.Element = dom.window.Element
  globalThis.Node = dom.window.Node
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  const root = createRoot(document.getElementById('root'))
  const options = [
    { value: 'a', label: 'A' },
    { value: 'b', label: 'B' },
    { value: 'c', label: 'C' },
  ]
  try {
    await act(async () => root.render(
      h(WorkspaceTabsPage, { title: '测试', label: '测试', options, value: 'a', onChange: () => {} }, h('div', null, 'panel A')),
    ))
    const panel = document.querySelector('.trada-workspace-tabs__panel')
    assert.equal(panel.classList.contains('trada-workspace-tabs__panel--animating'), false)

    await act(async () => root.render(
      h(WorkspaceTabsPage, { title: '测试', label: '测试', options, value: 'c', onChange: () => {} }, h('div', null, 'panel C')),
    ))
    assert.equal(panel.classList.contains('trada-workspace-tabs__panel--animating'), true)
    assert.equal(panel.classList.contains('trada-workspace-tabs__panel--dir-forward'), true)

    await act(async () => root.render(
      h(WorkspaceTabsPage, { title: '测试', label: '测试', options, value: 'b', onChange: () => {} }, h('div', null, 'panel B')),
    ))
    assert.equal(panel.classList.contains('trada-workspace-tabs__panel--animating'), true)
    assert.equal(panel.classList.contains('trada-workspace-tabs__panel--dir-backward'), true)

    await act(async () => root.render(
      h(ContentRefreshTransition, { transitionKey: 'step-1', transitionIndex: 1, transitionDurationMs: 200 }, h('div', null, 'Step 1')),
    ))
    const wrapper = document.querySelector('.trada-content-transition')
    await act(async () => root.render(
      h(ContentRefreshTransition, { transitionKey: 'step-2', transitionIndex: 2, transitionDurationMs: 200 }, h('div', null, 'Step 2')),
    ))
    assert.equal(wrapper.classList.contains('trada-content-transition--dir-forward'), true)

    await act(async () => root.render(
      h(ContentRefreshTransition, { transitionKey: 'step-0', transitionIndex: 0, transitionDurationMs: 200 }, h('div', null, 'Step 0')),
    ))
    assert.equal(wrapper.classList.contains('trada-content-transition--dir-backward'), true)
  } finally {
    try { await act(async () => root.unmount()) } finally { dom.window.close() }
  }
})

test('ContentRefreshTransition cascades top-to-bottom over 180ms (160ms tab), animates page skeletons immediately in parallel with loading, and ignores local block loaders', async () => {
  const { createRoot } = await import('react-dom/client')
  const { act } = await import('react')
  const { ContentRefreshTransition, TRADA_MOTION_DURATION_MS } = await tsImport('../src/motion.tsx', import.meta.url)
  const { computeCascadeTimings, TRADA_PAGE_SETTLE_DURATION_MS } = await tsImport('../src/cascade.ts', import.meta.url)
  const { LoadingState } = await tsImport('../src/states.tsx', import.meta.url)

  assert.equal(TRADA_MOTION_DURATION_MS.page, 180)
  assert.equal(TRADA_MOTION_DURATION_MS.tab, 160)
  assert.equal(TRADA_PAGE_SETTLE_DURATION_MS, 160)
  for (const [count, total] of [[3, 180], [8, 180], [3, 160], [6, 160], [3, 120]]) {
    const timings = computeCascadeTimings(count, total)
    assert.equal(timings.length, count)
    assert.equal(timings[0].delayMs, 0)
    assert.equal(timings.at(-1).delayMs + timings.at(-1).durationMs, total)
  }

  const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'http://localhost', pretendToBeVisual: true })
  globalThis.window = dom.window
  globalThis.document = dom.window.document
  globalThis.HTMLElement = dom.window.HTMLElement
  globalThis.Element = dom.window.Element
  globalThis.Node = dom.window.Node
  globalThis.MutationObserver = dom.window.MutationObserver
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  const root = createRoot(document.getElementById('root'))
  try {
    await act(async () => root.render(
      h(ContentRefreshTransition, { transitionKey: 'route-a' }, h('section', { className: 'workspace' },
        h('div', { className: 'workspace-content' },
          h('section', { className: 'panel' }, 'Panel A1'),
          h('section', { className: 'panel' }, 'Panel A2'),
        ),
      )),
    ))
    const wrapper = document.querySelector('.trada-content-transition')
    assert.ok(wrapper)
    assert.equal(wrapper.classList.contains('trada-content-transition--animating'), false)

    // Switch to route-b showing a page-level skeleton: immediately slides the skeleton bands in from top to bottom.
    await act(async () => root.render(
      h(ContentRefreshTransition, { transitionKey: 'route-b' }, h(LoadingState, { variant: 'page', message: '正在加载页面…' })),
    ))
    assert.equal(wrapper.classList.contains('trada-content-transition--animating'), true)
    assert.equal(wrapper.classList.contains('trada-content-transition--cascade'), true)
    const skeletonTargets = [...wrapper.querySelectorAll('[data-trada-cascade]')]
    assert.equal(skeletonTargets.length, 3)
    const skeletonDelays = skeletonTargets.map((el) => Number.parseInt(el.style.getPropertyValue('--trada-cascade-delay'), 10))
    const skeletonDurations = skeletonTargets.map((el) => Number.parseInt(el.style.getPropertyValue('--trada-cascade-duration'), 10))
    assert.equal(skeletonDelays[0], 0)
    assert.ok(skeletonDelays[1] > skeletonDelays[0] && skeletonDelays[2] > skeletonDelays[1])
    assert.equal(skeletonDelays[2] + skeletonDurations[2], 180)

    // Real content arrives in parallel: seamlessly hands off to cascading the real panels from top to bottom.
    await act(async () => {
      root.render(
        h(ContentRefreshTransition, { transitionKey: 'route-b' }, h('section', { className: 'workspace' },
          h('div', { className: 'workspace-content' },
            h('section', { className: 'panel' }, 'Panel B1'),
            h('section', { className: 'panel' }, 'Panel B2'),
            h('section', { className: 'panel' }, 'Panel B3'),
          ),
        )),
      )
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
    assert.equal(wrapper.classList.contains('trada-content-transition--animating'), true)
    assert.equal(wrapper.classList.contains('trada-content-transition--settled'), true)
    const realTargets = [...wrapper.querySelectorAll('.panel[data-trada-cascade]')]
    assert.equal(realTargets.length, 3)
    assert.ok(realTargets.every((el) => el.getAttribute('data-trada-cascade')?.startsWith('settled-')))

    // Switch to route-c containing a local block-level LoadingState inside a panel: does NOT trigger a second page handoff when that local loader finishes.
    await act(async () => root.render(
      h(ContentRefreshTransition, { transitionKey: 'route-c' }, h('section', { className: 'workspace' },
        h('div', { className: 'workspace-content' },
          h('section', { className: 'panel' }, 'Account Info'),
          h('section', { className: 'panel' }, h(LoadingState, { message: '正在加载信任设备' })),
        ),
      )),
    ))
    const initialToken = wrapper.querySelector('.panel[data-trada-cascade]')?.getAttribute('data-trada-cascade')
    assert.ok(initialToken)
    await act(async () => {
      root.render(
        h(ContentRefreshTransition, { transitionKey: 'route-c' }, h('section', { className: 'workspace' },
          h('div', { className: 'workspace-content' },
            h('section', { className: 'panel' }, 'Account Info'),
            h('section', { className: 'panel' }, h('div', null, 'Device 1')),
          ),
        )),
      )
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
    assert.equal(wrapper.querySelector('.panel[data-trada-cascade]')?.getAttribute('data-trada-cascade'), initialToken)

    // Reduced-motion mode disables cascade stamping cleanly.
    dom.window.matchMedia = (query) => ({ matches: query.includes('reduce'), media: query, addEventListener() {}, removeEventListener() {} })
    await act(async () => root.render(
      h(ContentRefreshTransition, { transitionKey: 'route-d' }, h('section', { className: 'panel' }, 'Static Page')),
    ))
    assert.equal(wrapper.classList.contains('trada-content-transition--animating'), false)
    assert.equal(wrapper.querySelectorAll('[data-trada-cascade]').length, 0)
  } finally {
    try { await act(async () => root.unmount()) } finally { dom.window.close() }
  }
})

test('design-system CSS enforces 4-step font-weight scale, no italic/transition-all, CJK typography defaults, origin-aware popovers, and no one-sided accent bars', () => {
  const srcRoot = new URL('../src/', import.meta.url)
  const cssFiles = readdirSync(srcRoot, { recursive: true })
    .filter((name) => name.endsWith('.css') && !name.startsWith('styles/fonts/'))
  const violations = []
  for (const file of cssFiles) {
    const css = readFileSync(new URL(file, srcRoot), 'utf8')
    for (const rule of collectCssRules(css)) {
      for (const part of rule.body.split(';')) {
        const colon = part.indexOf(':')
        if (colon < 0) continue
        const property = part.slice(0, colon).trim()
        const value = part.slice(colon + 1).trim()
        if (property === 'font-weight' && /^(550|650|750|800|900)$/.test(value)) {
          violations.push(`${file}:${rule.line} non-standard font-weight: ${value}`)
        }
        if (property === 'font-style' && value === 'italic') {
          violations.push(`${file}:${rule.line} disallowed font-style: italic`)
        }
        if (property === 'transition' && /\ball\b/.test(value)) {
          violations.push(`${file}:${rule.line} disallowed transition: all`)
        }
      }
    }
  }
  assert.deepEqual(violations, [])

  const baseCss = readCss('../src/styles/base.css')
  assert.match(baseCss, /line-break:\s*strict/)
  assert.match(baseCss, /overflow-wrap:\s*break-word/)
  assert.match(baseCss, /:where\(h1,\s*h2,\s*h3\)[\s\S]*text-wrap:\s*balance/)
  assert.match(baseCss, /::selection[\s\S]*var\(--color-brand-soft\)/)
  assert.match(baseCss, /caret-color:\s*var\(--color-brand\)/)

  const motionCss = readCss('../src/motion.css')
  assert.match(motionCss, /\.trada-motion-surface--popover[\s\S]*transform-origin:\s*var\(--trada-floating-origin,\s*top center\)/)
  assert.match(motionCss, /\.trada-motion-surface--tooltip[\s\S]*transform-origin:\s*var\(--trada-floating-origin,\s*top center\)/)

  const inputsCss = readCss('../src/styles/inputs.css')
  assert.match(inputsCss, /:is\(\.primary-button,\s*\.secondary-button,\s*\.danger-button,\s*\.danger-subtle-button,\s*\.black-button\):not\(:disabled\):not\(\[aria-disabled="true"\]\):active/)
  assert.match(inputsCss, /\.choice-select-trigger:not\(:disabled\):not\(\[aria-disabled="true"\]\):active/)

  const noticesCss = readCss('../src/styles/deletionNotices.css')
  assert.doesNotMatch(noticesCss, /\.trada-deletion-notice\[data-unread\][^}]*border-left:\s*3px/)

  const surfacesCss = readCss('../src/styles/components/surfaces.css')
  assert.doesNotMatch(surfacesCss, /\.trada-field-provenance__excerpt[^}]*border-left:\s*2px/)

  const radioCss = readCss('../src/radio.css')
  assert.doesNotMatch(radioCss, /\.trada-radio-option--checked[^}]*inset 3px 0 0/)
})

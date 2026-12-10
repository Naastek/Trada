import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test, { afterEach, beforeEach } from 'node:test'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { JSDOM } from 'jsdom'
import { tsImport } from 'tsx/esm/api'
import { collectCssRules } from './css-test-utils.mjs'

const {
  VisualManualPage,
  ManualFlowDiagram,
  ManualUiAnatomy,
  ManualStepStrip,
  ManualFormulaBar,
  ManualRuleContrast,
} = await tsImport('../src/visualManual.tsx', import.meta.url)

const h = React.createElement
let dom
let root

beforeEach(() => {
  dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'http://localhost', pretendToBeVisual: true })
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  for (const name of ['window', 'document', 'HTMLElement', 'HTMLButtonElement', 'SVGElement', 'Element', 'Node', 'KeyboardEvent', 'MouseEvent', 'Event']) {
    if (dom.window[name]) globalThis[name] = name === 'window' ? dom.window : dom.window[name]
  }
  globalThis.window = dom.window
  globalThis.document = dom.window.document
  window.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} })
  root = createRoot(document.getElementById('root'))
})

afterEach(async () => {
  await act(async () => root.unmount())
  dom.window.close()
})

async function render(element) {
  await act(async () => root.render(element))
}

test('VisualManualPage switches tabs via click and keyboard arrows and renders headerActions', async () => {
  const changes = []
  function Harness() {
    const [tab, setTab] = React.useState('flow')
    return h(VisualManualPage, {
      activeTab: tab,
      onTabChange: (next) => {
        changes.push(next)
        setTab(next)
      },
      headerActions: h('a', { href: '#flow', className: 'text-action' }, '全景工作流 ↗'),
      tabs: [
        { value: 'flow', label: '核心流程', content: h('div', { 'data-panel': 'flow' }, '流程画布') },
        { value: 'anatomy', label: '界面图解', content: h('div', { 'data-panel': 'anatomy' }, '骨骼图解') },
        { value: 'rules', label: '规则与红线', content: h('div', { 'data-panel': 'rules' }, '规则对照') },
      ],
    })
  }

  await render(h(Harness))
  const tabs = [...document.querySelectorAll('[role="tab"]')]
  assert.equal(tabs.length, 3)
  assert.equal(tabs[0].getAttribute('aria-selected'), 'true')
  assert.ok(document.querySelector('[data-panel="flow"]'))
  assert.equal(document.querySelector('.trada-workspace-tabs__actions a')?.textContent, '全景工作流 ↗')

  await act(async () => tabs[1].click())
  assert.deepEqual(changes, ['anatomy'])
  assert.equal(tabs[1].getAttribute('aria-selected'), 'true')
  assert.ok(document.querySelector('[data-panel="anatomy"]'))

  await act(async () => {
    tabs[1].dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
  })
  assert.deepEqual(changes, ['anatomy', 'rules'])
  assert.ok(document.querySelector('[data-panel="rules"]'))
})

test('ManualFlowDiagram triggers onSelect on interactive nodes and blocks readonly nodes', async () => {
  const clicked = []
  const columns = [
    {
      id: 'c1',
      title: '01 · 建档',
      nodes: [
        {
          id: 'master',
          step: '01',
          title: '客户主档',
          role: '全员',
          summary: '维护签约主体与抬头',
          artifact: '主档生效',
          onSelect: () => clicked.push('master'),
        },
      ],
    },
    {
      id: 'c2',
      title: '02 · 并行履约',
      nodes: [
        {
          id: 'fee',
          step: '02a',
          title: '费用登记',
          role: '业务员',
          summary: '录入海运与杂费凭证',
          artifact: '成本归集',
          onSelect: () => clicked.push('fee'),
        },
        {
          id: 'admin-cfg',
          step: '02b',
          title: '审批规则',
          role: '管理员',
          summary: '配置额度与复核路径',
          artifact: '系统规则',
          kind: 'readonly',
          actionLabel: '管理员配置',
          onSelect: () => clicked.push('should-not-fire'),
        },
      ],
    },
  ]
  const edges = [
    { from: 'master', to: 'fee', tone: 'primary' },
    { from: 'master', to: 'admin-cfg', tone: 'branch', label: '规则约束' },
  ]

  await render(h(ManualFlowDiagram, { columns, edges, title: '主流程' }))
  const interactiveBtn = document.querySelector('button[data-flow-node-id="master"]')
  const branchBtn = document.querySelector('button[data-flow-node-id="fee"]')
  const readonlyNode = document.querySelector('[data-flow-node-id="admin-cfg"]')

  assert.ok(interactiveBtn)
  assert.ok(branchBtn)
  assert.ok(readonlyNode)
  assert.equal(readonlyNode.tagName, 'DIV')
  assert.equal(readonlyNode.getAttribute('aria-disabled'), 'true')
  assert.equal(readonlyNode.dataset.flowNodeKind, 'readonly')
  assert.match(readonlyNode.textContent, /管理员配置/)

  await act(async () => {
    interactiveBtn.click()
    branchBtn.click()
    readonlyNode.click()
  })
  assert.deepEqual(clicked, ['master', 'fee'])
})

test('ManualUiAnatomy renders all 4 vector presets and syncs bidirectional anchor highlighting', async () => {
  const presets = ['table-drawer', 'split-canvas', 'tabs-queue-workbench', 'matrix-dock']
  const annotations = [
    { title: '顶栏筛选与检索', summary: '输入关键词实时过滤当前台账' },
    { title: '核心工作主区', summary: '首列冻结，支持键盘与横向滚动' },
    { title: '右侧透视抽屉', summary: '点选记录查看上下游明细链路' },
    { title: '关键焦点与交付坞', summary: '确认风险提示后一键导出归档' },
  ]

  for (const preset of presets) {
    const activeLog = []
    await render(h(ManualUiAnatomy, {
      key: preset,
      preset,
      annotations,
      canvasDecoration: preset === 'split-canvas' ? 'crop' : undefined,
      onActiveChange: (idx) => activeLog.push(idx),
    }))

    const rootSection = document.querySelector(`[data-anatomy-preset="${preset}"]`)
    assert.ok(rootSection, `preset ${preset} should render`)
    assert.equal(rootSection.querySelectorAll('[data-anatomy-pin]').length, 4)
    assert.equal(rootSection.querySelectorAll('[data-anatomy-legend]').length, 4)

    // Default active index is 0
    assert.equal(rootSection.querySelector('[data-anatomy-legend="0"]').dataset.anatomyActive, 'true')
    assert.equal(rootSection.querySelector('[data-anatomy-zone="1"]').dataset.anatomyActive, 'true')

    // Clicking pin 2 highlights both zone 3 and legend 2
    await act(async () => rootSection.querySelector('[data-anatomy-pin="2"]').click())
    assert.equal(rootSection.querySelector('[data-anatomy-legend="2"]').dataset.anatomyActive, 'true')
    assert.equal(rootSection.querySelector('[data-anatomy-zone="3"]').dataset.anatomyActive, 'true')
    assert.equal(rootSection.querySelector('[data-anatomy-legend="0"]').dataset.anatomyActive, 'false')

    // Clicking legend 3 highlights zone 4
    await act(async () => rootSection.querySelector('[data-anatomy-legend="3"]').click())
    assert.equal(rootSection.querySelector('[data-anatomy-zone="4"]').dataset.anatomyActive, 'true')
    assert.deepEqual(activeLog, [2, 3])
  }
})

test('ManualStepStrip, ManualFormulaBar and ManualRuleContrast render accessible structures', async () => {
  await render(h('div', null,
    h(ManualStepStrip, {
      title: '三步上手',
      steps: [
        { title: '选合同', detail: '确认客户与币种' },
        { title: '核单据', detail: '逐项比对附件' },
        { title: '导出归档', detail: '自动写入台账' },
      ],
    }),
    h(ManualFormulaBar, {
      title: '订单毛利口径',
      tokens: [
        { kind: 'operand', label: '合同收款', sublabel: '原币' },
        { kind: 'operator', label: '−' },
        { kind: 'operand', label: '采购与物流成本', tone: 'warning' },
        { kind: 'operator', label: '=' },
        { kind: 'result', label: '订单毛利', sublabel: '分币种列示' },
      ],
      note: '严禁跨币种直接相加',
    }),
    h(ManualRuleContrast, {
      title: '财务红线',
      items: [
        {
          doTitle: '同币种独立汇总',
          doDetail: 'USD 与 CNY 分别展示小计',
          dontTitle: '混币种相加',
          dontDetail: '系统阻断并要求先选定单一结算币种',
        },
      ],
    }),
  ))

  assert.equal(document.querySelectorAll('.trada-manual-steps__item').length, 3)
  assert.equal(document.querySelectorAll('.trada-manual-steps__connector').length, 2)
  assert.equal(document.querySelector('[data-formula-kind="result"]')?.textContent, '订单毛利分币种列示')
  assert.match(document.querySelector('.trada-manual-formula__note')?.textContent ?? '', /严禁跨币种直接相加/)
  assert.equal(document.querySelectorAll('.trada-manual-contrast [role="columnheader"]').length, 2)
  assert.equal(document.querySelectorAll('.trada-manual-contrast [role="cell"]').length, 2)
})

test('visualManual.css uses semantic tokens only, no hardcoded colors, valid radii and >=12px text', () => {
  const css = readFileSync(new URL('../src/styles/visualManual.css', import.meta.url), 'utf8')
  const rules = collectCssRules(css)
  assert.ok(rules.length > 20, 'visualManual.css should define rules')
  const violations = []
  for (const rule of rules) {
    for (const part of rule.body.split(';')) {
      const colon = part.indexOf(':')
      if (colon < 0) continue
      const property = part.slice(0, colon).trim()
      const value = part.slice(colon + 1).trim()
      if (!property.startsWith('--') && /#[0-9a-f]{3,8}\b|rgba?\(/i.test(value)) {
        violations.push(`hardcoded color at line ${rule.line}: ${property}: ${value}`)
      }
      if (property === 'border-radius' && /(?:^|\s)(?:9|1[0-5])px\b/.test(value)) {
        violations.push(`disallowed radius at line ${rule.line}: ${value}`)
      }
      if (property === 'font-size') {
        const match = /^(\d*\.?\d+)px$/.exec(value)
        if (match && Number(match[1]) < 12) {
          violations.push(`sub-12px font-size at line ${rule.line}: ${value}`)
        }
      }
      if (property === 'transition' && /\ball\b/.test(value)) {
        violations.push(`transition: all forbidden at line ${rule.line}`)
      }
    }
  }
  assert.deepEqual(violations, [])
})

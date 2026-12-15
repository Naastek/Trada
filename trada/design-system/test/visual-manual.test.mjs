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

test('VisualManualPage merges flow, anatomy and rules into single-screen stage focus accordion with click, 1..N keys, pin sync and node jump', async () => {
  const jumped = []
  const flowColumns = [
    {
      id: 'col-archive',
      title: '01 · 资料与建档',
      nodes: [
        { id: 'folio', step: '01', title: 'Folio 资料核备', summary: '核对法人主体与仓点。', kind: 'readonly', actionLabel: '基础底座' },
        { id: 'entry', step: '02', title: '合同录入', summary: '录入采销合同条款。', onSelect: () => jumped.push('entry') },
      ],
    },
    {
      id: 'col-manage',
      title: '02 · 归组配货',
      nodes: [
        { id: 'contracts', step: '03a', title: '合同管理', summary: '多标签管理客户子业务。', onSelect: () => jumped.push('contracts') },
      ],
    },
    {
      id: 'col-draft',
      title: '03 · 排车出单',
      nodes: [
        { id: 'draft', step: '04', title: '制单台', summary: '核验车船并生成横版 A4 盖章 PDF。', onSelect: () => jumped.push('draft') },
      ],
    },
  ]

  const tabs = [
    {
      value: 'flow',
      label: '核心流程',
      content: h(ManualFlowDiagram, { title: '合同履约全链路', columns: flowColumns }),
    },
    {
      value: 'anatomy',
      label: '界面图解',
      content: h(React.Fragment, null,
        h(ManualUiAnatomy, {
          preset: 'tabs-queue-workbench',
          title: '合同管理多标签工作台',
          annotations: [
            { title: '多合同标签栏', summary: '保活多个合同页签' },
            { title: '客户名录树', summary: '按集团查看客户子业务' },
            { title: '采销双区主表', summary: '对照销售与配套采购' },
            { title: '履约进度链路', summary: '零金额展示发运状态' },
          ],
        }),
        h(ManualUiAnatomy, {
          preset: 'split-canvas',
          canvasDecoration: 'seal',
          title: '制单台纸面工作台',
          annotations: [
            { title: '多草稿标签栏', summary: '并行起草多批排车' },
            { title: '横版 A4 真实纸面预览', summary: '自动落位签章' },
            { title: '收发货与车船编辑', summary: '独立登记前后程异车' },
            { title: '底部校验与 PDF 交付坞', summary: '拦截超余量并导出 PDF' },
          ],
        }),
      ),
    },
    {
      value: 'rules',
      label: '规则与红线',
      content: h(React.Fragment, null,
        h(ManualStepStrip, {
          title: '三层财务可见性隔离',
          steps: [
            { step: '01', title: '日常履约', detail: '零单价零总额脱敏' },
            { step: '02', title: '商业条款', detail: '按独立条款权限开放' },
          ],
        }),
        h(ManualRuleContrast, {
          title: '履约红线与防错标准',
          items: [
            { doTitle: '签约选具体主体', doDetail: '区分库存仓与客户地点', dontTitle: '拿集团直接签约', dontDetail: '系统拦截开票核销' },
            { doTitle: '退回发票原位修订', doDetail: '未填项保持留空', dontTitle: '将未填项静默填 0', dontDetail: '污染实收台账' },
          ],
        }),
      ),
    },
  ]

  await render(h(VisualManualPage, {
    tabs,
    headerActions: h('a', { href: '#flow', className: 'text-action' }, '全景工作流 ↗'),
  }))

  // Top 3-tab bar is eliminated
  assert.equal(document.querySelectorAll('[role="tab"]').length, 0)
  assert.ok(document.querySelector('[data-manual-layout="focus-accordion"]'))
  assert.equal(document.querySelector('.trada-manual-focus__actions a')?.textContent, '全景工作流 ↗')

  // 3 stages exist; stage 0 is expanded and stages 1..2 are collapsed rails
  const cols = [...document.querySelectorAll('[data-manual-stage]')]
  assert.equal(cols.length, 3)
  assert.equal(cols[0].dataset.active, 'true')
  assert.equal(cols[1].dataset.active, 'false')
  assert.equal(cols[2].dataset.active, 'false')

  // Collapsed rails are minimal signposts: zero mantra boxes and zero red/green rule boxes
  assert.equal(document.querySelectorAll('.trada-manual-rail__mantra, .trada-manual-rail__ok, .trada-manual-rail__err').length, 0)

  // Stage 0 (01 资料与建档) renders full-width node dossiers and does NOT leak unrelated stage anatomies
  assert.equal(document.querySelectorAll('[data-manual-op-card]').length, 2)
  assert.match(document.body.textContent, /核对法人主体与仓点/)
  assert.match(document.body.textContent, /录入采销合同条款/)
  assert.equal(document.querySelector('[data-anatomy-preset]'), null)

  // On-demand toggle exposes all anatomies cleanly even from stage 0
  const anatomyToggle = document.querySelector('[data-manual-anatomy-toggle="true"]')
  assert.ok(anatomyToggle)
  assert.match(anatomyToggle.textContent, /查看全部界面图解 \(2\)/)
  await act(async () => anatomyToggle.click())
  assert.ok(document.querySelector('[data-anatomy-preset="tabs-queue-workbench"]'))
  await act(async () => anatomyToggle.click())
  assert.equal(document.querySelector('[data-anatomy-preset]'), null)

  // Readonly node blocked, interactive node jumps
  const folioNode = document.querySelector('[data-flow-node-id="folio"]')
  assert.equal(folioNode?.dataset.flowNodeKind, 'readonly')
  assert.equal(folioNode?.getAttribute('aria-disabled'), 'true')
  await act(async () => document.querySelector('button[data-flow-node-id="entry"]').click())
  assert.deepEqual(jumped, ['entry'])

  // Click collapsed stage 2 (03 排车出单) -> auto-switches to 制单台纸面工作台 (split-canvas)
  await act(async () => cols[2].querySelector('.trada-manual-rail').click())
  assert.equal(document.querySelector('[data-manual-stage="2"]').dataset.active, 'true')
  assert.ok(document.querySelector('[data-anatomy-preset="split-canvas"]'))

  // Click pin ② -> highlights zone 2 & legend 1 bidirectionally
  await act(async () => document.querySelector('[data-anatomy-pin="1"]').click())
  assert.equal(document.querySelector('[data-anatomy-pin="1"]').textContent, '②')
  assert.equal(document.querySelector('[data-anatomy-legend="1"]').dataset.anatomyActive, 'true')
  assert.equal(document.querySelector('[data-anatomy-zone="2"]').dataset.anatomyActive, 'true')

  // Press digit key '2' -> switches to stage index 1 (02 归组配货) and tabs-queue-workbench
  await act(async () => {
    window.dispatchEvent(new window.KeyboardEvent('keydown', { key: '2', bubbles: true }))
  })
  assert.equal(document.querySelector('[data-manual-stage="1"]').dataset.active, 'true')
  assert.ok(document.querySelector('[data-anatomy-preset="tabs-queue-workbench"]'))

  // Expanding all rules shows every rule item in dual-column contrast
  assert.equal(document.querySelectorAll('.trada-manual-dual-rule').length, 1)
  await act(async () => document.querySelector('.trada-manual-rules-bar__toggle').click())
  assert.equal(document.querySelectorAll('.trada-manual-dual-rule').length, 2)
  assert.match(document.body.textContent, /将未填项静默填 0/)
})

test('VisualManualPage falls back to legacy tab switching for custom non-flow panels', async () => {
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

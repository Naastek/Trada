import { CircleHelp, Download, Pencil, Plus, Server, SlidersHorizontal, Trash2, Upload } from 'lucide-react'
import { useId, useRef, useState } from 'react'
import { ButtonGroup, CopyButton, InlineEdit, RollingNumber, SegmentedControl as SharedSegmentedControl } from '@trada/ui/controls'
import { NumericField } from '@trada/ui/form'
import { CollapsiblePanel } from '@trada/ui/surfaces'
import { RadioGroup } from '@trada/ui/radio'
import { FloatingAction, FloatingPopover } from '@trada/ui/floating'
import { FeishuMark, SyncStatusBar, SyncStatusReadout } from '@trada/ui/syncStatus'
import {
  Button,
  Checkbox,
  CheckboxField,
  Chip,
  ChipList,
  ChoiceSelectControl,
  Field,
  FormActions,
  FormGrid,
  FormSummary,
  IconButton,
  Page,
  PageActions,
  Panel,
  RowActions,
  Stack,
  Switch,
  SwitchField,
  TableActions,
  TextAction,
} from '../../components/Primitives'
import { CoverageBadge } from '../../components/CoverageBadge'
import { StatusCell } from '../../components/StatusCell'
import { MiniTimeline } from '../../components/MiniTimeline'

export function ComponentDemoPage() {
  const [exampleMonth, setExampleMonth] = useState('2026-09')
  const [exampleChoice, setExampleChoice] = useState('summary')
  const [checkboxChecked, setCheckboxChecked] = useState(true)
  const [switchChecked, setSwitchChecked] = useState(true)
  const [demoSegment, setDemoSegment] = useState('matrix')
  const [demoNumber, setDemoNumber] = useState(1482600)
  const [demoStepQty, setDemoStepQty] = useState('2')
  const [demoInlineTitle, setDemoInlineTitle] = useState('上海洋山保税仓')
  const [demoZoom, setDemoZoom] = useState(100)
  const [summaryOpen, setSummaryOpen] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [tooltipOpen, setTooltipOpen] = useState(false)
  const [summaryPeriod, setSummaryPeriod] = useState(['this-week'])
  const [summaryView, setSummaryView] = useState('overview')
  const [menuOpenedFromKeyboard, setMenuOpenedFromKeyboard] = useState(false)
  const summaryActionRef = useRef<HTMLButtonElement | null>(null)
  const menuActionRef = useRef<HTMLButtonElement | null>(null)
  const tooltipActionRef = useRef<HTMLButtonElement | null>(null)
  const summaryId = useId()
  const menuId = useId()
  const tooltipId = useId()
  const closeSummaryMenu = () => {
    setMenuOpen(false)
    setMenuOpenedFromKeyboard(false)
  }

  return (
    <Page title="Stoka 组件样例">
      <Stack>
        <Panel title="按钮与动作" titleHint="页面统一使用 Button / IconButton / TextAction，不手写按钮 class">
          <Stack compact>
            <PageActions>
              <Button icon={<Plus size={15} />} variant="primary">主操作</Button>
              <Button icon={<Download size={15} />}>次操作</Button>
              <Button variant="danger">危险操作</Button>
              <Button disabled icon={<Upload size={15} />}>禁用状态</Button>
            </PageActions>
            <RowActions>
              <IconButton icon={<Pencil size={14} />} label="编辑行" />
              <TextAction danger icon={<Trash2 size={13} />}>删除行</TextAction>
            </RowActions>
            <TableActions>
              <TextAction icon={<Pencil size={13} />}>编辑</TextAction>
              <TextAction danger icon={<Trash2 size={13} />}>删除</TextAction>
            </TableActions>
          </Stack>
        </Panel>
        <Panel title="底栏粘性交付坞" titleHint="全局动作停靠于底栏，左侧呈现状态摘要、右侧收纳内联控制轨，浮层向上展开。">
          <div className="stoka-plan-dock stoka-plan-dock--demo" role="group" aria-label="快捷工具样例">
            <div className="stoka-plan-dock__left">
              <span className="stoka-plan-dock__status">当前按原始客户计划（100%）运行</span>
            </div>
            <div className="stoka-plan-dock__right">
              <div className="stoka-plan-dock__rail">
                <FloatingAction
                  active={summaryOpen}
                  aria-controls={summaryId}
                  aria-expanded={summaryOpen}
                  aria-haspopup="dialog"
                  icon={<SlidersHorizontal aria-hidden="true" size={16} />}
                  label="查看摘要"
                  ref={summaryActionRef}
                  onClick={() => setSummaryOpen((current) => !current)}
                />
                <span className="stoka-plan-dock__sep" aria-hidden="true" />
                <FloatingAction
                  active={menuOpen}
                  aria-controls={menuId}
                  aria-expanded={menuOpen}
                  aria-haspopup="menu"
                  label="选择视图"
                  ref={menuActionRef}
                  onClick={(event) => {
                    setMenuOpenedFromKeyboard(event.detail === 0)
                    setMenuOpen((current) => !current)
                  }}
                  onKeyDown={(event) => {
                    if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(event.key)) {
                      event.preventDefault()
                      setMenuOpenedFromKeyboard(true)
                      setMenuOpen(true)
                    }
                  }}
                />
                <span className="stoka-plan-dock__sep" aria-hidden="true" />
                <FloatingAction
                  aria-describedby={tooltipId}
                  icon={<CircleHelp aria-hidden="true" size={16} />}
                  label="查看提示"
                  ref={tooltipActionRef}
                  onBlur={() => setTooltipOpen(false)}
                  onFocus={() => setTooltipOpen(true)}
                  onMouseEnter={() => setTooltipOpen(true)}
                  onMouseLeave={() => setTooltipOpen(false)}
                />
              </div>
            </div>
          </div>
          <FloatingPopover
            anchorRef={summaryActionRef}
            exclusiveGroup="stoka-component-demo"
            id={summaryId}
            label="本周计划摘要"
            open={summaryOpen}
            placement="top-end"
            width={288}
            onClose={() => setSummaryOpen(false)}
          >
            <Stack compact>
              <strong>本周计划摘要</strong>
              <span>计划供应 12.000 吨，当前覆盖可支持本周排程。</span>
              <ChoiceSelectControl
                allLabel="全部周期"
                ariaLabel="选择摘要周期"
                label="周期"
                options={[
                  { label: '本周', value: 'this-week' },
                  { label: '下周', value: 'next-week' },
                ]}
                selectedValues={summaryPeriod}
                sortOptions={false}
                onSelectedValuesChange={setSummaryPeriod}
              />
            </Stack>
          </FloatingPopover>
          <FloatingPopover
            anchorRef={menuActionRef}
            exclusiveGroup="stoka-component-demo"
            id={menuId}
            initialFocus={menuOpenedFromKeyboard}
            label="选择摘要视图"
            open={menuOpen}
            placement="top-end"
            role="menu"
            width={200}
            onClose={closeSummaryMenu}
          >
            {[
              { label: '概览', value: 'overview' },
              { label: '按仓查看', value: 'warehouse' },
            ].map((option) => (
              <button
                aria-checked={summaryView === option.value}
                className="table-filter-option"
                key={option.value}
                role="menuitemradio"
                type="button"
                onClick={() => {
                  setSummaryView(option.value)
                  closeSummaryMenu()
                }}
              >
                {option.label}
              </button>
            ))}
          </FloatingPopover>
          <FloatingPopover
            anchorRef={tooltipActionRef}
            id={tooltipId}
            label="快捷工具提示"
            open={tooltipOpen}
            placement="top"
            role="tooltip"
            width={220}
            onClose={() => setTooltipOpen(false)}
          >
            可用 Tab 聚焦动作；菜单打开后可用方向键切换选项。
          </FloatingPopover>
        </Panel>
        <Panel title="同步状态" titleHint="只显示来源与真实状态或最近成功时间；详情在悬停、聚焦或点击后查看。">
          <SyncStatusBar label="同步状态样例">
            <SyncStatusReadout icon={<Server aria-hidden="true" size={16} />} label="后端数据最近成功 15:42" value="15:42"
              detail="后端数据：当前视角最近成功读取的时间（北京时间）。" />
            <SyncStatusReadout icon={<FeishuMark />} label="飞书资料同步失败" value="失败" tone="danger"
            detail="飞书资料同步最近一次失败，需在同步状态中核对原因。" />
          </SyncStatusBar>
        </Panel>
        <Panel title="表单脚手架" titleHint="FormGrid + FormSummary + FormActions 组合录入区">
          <FormGrid onSubmit={(event) => event.preventDefault()}>
            <Field label="示例字段" value="" onChange={() => undefined} placeholder="只读样例" disabled />
            <Field label="数量吨" type="number" value="" onChange={() => undefined} disabled />
            <Field label="示例月份" type="month" value={exampleMonth} onChange={setExampleMonth} />
            <RadioGroup ariaLabel="示例展示方式" value={exampleChoice} onChange={setExampleChoice} options={[{ value: 'summary', label: '摘要' }, { value: 'detail', label: '明细' }, { value: 'unavailable', label: '未开通', disabled: true }]} />
            <FormSummary>
              汇总条：<strong>12</strong>
              <span>用于显示换算、校验和导入摘要。</span>
            </FormSummary>
            <FormActions>
              <Button disabled type="submit" variant="primary">保存</Button>
              <Button disabled>取消</Button>
            </FormActions>
          </FormGrid>
        </Panel>
        <Panel title="复选与开关" titleHint="Checkbox 用于选择，Switch 用于即时启停；两者均由 @trada/ui 统一提供">
          <Stack compact>
            <PageActions>
              <Checkbox ariaLabel="单独复选样例" checked={checkboxChecked} onCheckedChange={setCheckboxChecked} />
              <Checkbox ariaLabel="半选样例" checked="mixed" readOnly />
              <Checkbox ariaLabel="禁用复选样例" checked={false} disabled />
              <Switch ariaLabel="单独开关样例" checked={switchChecked} onCheckedChange={setSwitchChecked} />
            </PageActions>
            <CheckboxField checked={checkboxChecked} description="用于表单中的普通布尔选择。" label="随表单保存" onCheckedChange={setCheckboxChecked} />
            <SwitchField checked={switchChecked} description="用于立即生效的启用或停用状态。" label="启用自动处理" onCheckedChange={setSwitchChecked} />
          </Stack>
        </Panel>
        <Panel title="微交互与精修原语">
          <Stack compact>
            <PageActions>
              <SharedSegmentedControl
                ariaLabel="视图分段切换"
                options={[
                  { value: 'matrix', label: '全盘矩阵' },
                  { value: 'pool', label: '仓库产品池' },
                  { value: 'queue', label: '补货队列' },
                ]}
                value={demoSegment}
                onChange={(next) => {
                  setDemoSegment(next)
                  setDemoNumber(next === 'matrix' ? 1482600 : next === 'pool' ? 892450 : 2134900)
                }}
              />
              <CopyButton copiedLabel="已复制" label="复制合同号" value="RC-2026-1108" />
              <ButtonGroup ariaLabel="缩放操作组">
                <Button onClick={() => setDemoZoom((z) => Math.max(50, z - 25))}>缩小</Button>
                <Button onClick={() => setDemoZoom(100)}>{demoZoom}%</Button>
                <Button onClick={() => setDemoZoom((z) => Math.min(200, z + 25))}>放大</Button>
              </ButtonGroup>
            </PageActions>
            <PageActions>
              <strong><RollingNumber prefix="¥" value={demoNumber} /></strong>
              <InlineEdit ariaLabel="仓库简称" value={demoInlineTitle} onCommit={setDemoInlineTitle} />
            </PageActions>
            <FormGrid onSubmit={(event) => event.preventDefault()}>
              <NumericField
                allowNegative={false}
                integer
                label="安全库存下限"
                max={10}
                min={0}
                showStepper
                step={1}
                suffix="吨"
                value={demoStepQty}
                onChange={setDemoStepQty}
              />
            </FormGrid>
            <CollapsiblePanel title="平滑折叠面板样例" hint="0fr → 1fr 高度过渡">
              <span>展开收起无硬跳，收起态自动设置 inert 隔离键盘焦点。</span>
            </CollapsiblePanel>
          </Stack>
        </Panel>
        <Panel title="标签与拆分明细" titleHint="ChipList / Chip 用于大仓拆分、模板比例等短标签组">
          <ChipList>
            <Chip>上海仓 +3.000</Chip>
            <Chip>广州仓 +2.000</Chip>
            <Chip>青岛仓 +1.000</Chip>
          </ChipList>
        </Panel>
        <Panel title="覆盖状态">
          <PageActions>
            {[100, 82, 63, 32, 0].map((value) => <CoverageBadge key={value} percent={value} />)}
          </PageActions>
        </Panel>
        <Panel title="矩阵单元格">
          <Stack>
            <div className="grid-2">
              <StatusCell percent={96} shortageQtyTon="0.000" />
              <StatusCell percent={42} shortageQtyTon="28.000" />
            </div>
            <MiniTimeline values={[
              { label: 'W1', percent: 100 },
              { label: 'W2', percent: 86 },
              { label: 'W3', percent: 72 },
              { label: 'W4', percent: 38 },
            ]} />
          </Stack>
        </Panel>
      </Stack>
    </Page>
  )
}

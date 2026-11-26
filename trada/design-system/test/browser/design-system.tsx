import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Button, ButtonGroup, CopyButton, InlineEdit, RollingNumber, SegmentedControl } from '@trada/ui/controls'
import { Checkbox, Switch } from '@trada/ui/checkbox'
import { ChoiceSelectControl } from '@trada/ui/choiceSelect'
import { Field, SearchField, DisplayField, NumericField } from '@trada/ui/form'
import { CollapsiblePanel, Page, Panel, Modal, HelpTip } from '@trada/ui/surfaces'
import { WorkspaceTabsPage } from '@trada/ui/workspaceTabs'
import { ErrorState, LoadingState, EmptyState, SuccessState } from '@trada/ui/states'
import manifest from '../../../foundation/shared/src/app-manifest.json'
import '@trada/ui/motion.css'
import '@trada/ui/styles.css'

// This isolated contract fixture loads real consumer styles, without business
// accounts, APIs or persistence. It is not evidence of an App task succeeding.
const parameters = new URLSearchParams(location.search)
const app = parameters.get('app') ?? 'folio'
const entry = manifest.apps.find((item) => item.key === app && item.runtimeEnabled)
if (!entry?.frontend) throw new Error(`Unknown runtime frontend: ${app}`)
const workspace = entry.frontend.workspace.split('/').at(-1)
const styles = import.meta.glob('../../../../frontend/apps/*/src/{App,styles}.css')
const cssName = ['formdesk', 'stoka', 'seal', 'expenses'].includes(app) ? 'App' : 'styles'
const loadStyle = styles[`../../../../frontend/apps/${workspace}/src/${cssName}.css`]
if (!loadStyle) throw new Error(`Missing stylesheet: ${app}`)
await loadStyle()

const options = [{ value: 'alpha', label: '样例甲' }, { value: 'beta', label: '样例乙' }, { value: 'disabled', label: '不可选择', disabled: true }]
const grid = { display: 'grid', alignItems: 'end', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 180px), 1fr))', gap: 12 }

function Catalog() {
  const [query, setQuery] = useState('')
  const [values, setValues] = useState<string[]>([])
  const [open, setOpen] = useState(false)
  const [retried, setRetried] = useState(false)
  const [seg, setSeg] = useState('matrix')
  const [tab, setTab] = useState('profit')
  const [saving, setSaving] = useState(false)
  const [checked, setChecked] = useState<boolean | 'mixed'>('mixed')
  const [enabled, setEnabled] = useState(true)
  const [kpiValue, setKpiValue] = useState(1482600)
  const [stepQty, setStepQty] = useState('0')
  const [warehouse, setWarehouse] = useState('上海洋山保税仓')
  const [zoom, setZoom] = useState(100)
  const scheme = parameters.get('scheme')
  const theme = parameters.get('theme')
  if (scheme === 'dark' || scheme === 'light') document.documentElement.dataset.themeScheme = scheme
  if (theme) document.documentElement.dataset.theme = theme
  return (
    <main style={{ maxWidth: 1080, margin: '0 auto', padding: 16 }} data-catalog-app={app}>
      <Page title="共享组件契约" showTitle action={<Button onClick={() => setOpen(true)}>打开示例弹窗</Button>}>
        <Panel title="控件与状态" titleHint="使用当前 App 的真实样式，数据仅为组件样例。">
          <div style={grid}>
            <Field label="名称" value={query} onChange={setQuery} />
            <SearchField clearable={parameters.get('clearable') === '1'} ariaLabel="查找样例" value={query} onValueChange={setQuery} />
            <ChoiceSelectControl label="类别" ariaLabel="筛选类别" selectedValues={values} onSelectedValuesChange={setValues} options={options} />
            <ChoiceSelectControl label="类别" ariaLabel="不可用的类别" selectedValues={[]} onSelectedValuesChange={() => {}} options={options} disabled />
            <ChoiceSelectControl label="类别" ariaLabel="待修正的类别" selectedValues={[]} onSelectedValuesChange={() => {}} options={options} invalid />
            <DisplayField label="数量" value={0} />
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 12 }}>
            <Button variant="primary">主要操作</Button><Button>次要操作</Button><Button variant="danger">危险操作</Button><Button disabled>不可用操作</Button>
            <HelpTip label="示例说明" triggerText="字段说明" content="说明不改变当前输入或业务状态。" />
          </div>
        </Panel>
        <Panel title="微交互与精修原语（12 项实景验证）">
          <div style={{ display: 'grid', gap: 12 }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 10 }}>
              <SegmentedControl
                ariaLabel="视图分段"
                options={[
                  { value: 'matrix', label: '全盘矩阵' },
                  { value: 'pool', label: '仓库产品池' },
                  { value: 'queue', label: '补货队列' },
                ]}
                value={seg}
                onChange={(next) => {
                  setSeg(next)
                  setKpiValue(next === 'matrix' ? 1482600 : next === 'pool' ? 892450 : 2134900)
                }}
              />
              <Button
                loading={saving}
                loadingLabel="正在保存…"
                variant="primary"
                onClick={() => {
                  setSaving(true)
                  window.setTimeout(() => setSaving(false), 900)
                }}
              >
                保存资料
              </Button>
              <CopyButton copiedLabel="已复制" label="复制合同号" value="RC-2026-1108" />
              <ButtonGroup ariaLabel="原件缩放组">
                <Button onClick={() => setZoom((z) => Math.max(50, z - 25))}>缩小</Button>
                <Button onClick={() => setZoom(100)}>{zoom}%</Button>
                <Button onClick={() => setZoom((z) => Math.min(200, z + 25))}>放大</Button>
              </ButtonGroup>
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 14 }}>
              <Checkbox
                checked={checked}
                onCheckedChange={() => setChecked((cur) => (cur === false ? true : cur === true ? 'mixed' : false))}
              >
                批量勾选（三态形变）
              </Checkbox>
              <Switch checked={enabled} onCheckedChange={setEnabled}>自动同步</Switch>
              <strong style={{ fontSize: 20 }}><RollingNumber prefix="¥" value={kpiValue} /></strong>
              <InlineEdit ariaLabel="仓库简称" value={warehouse} onCommit={setWarehouse} />
            </div>
            <div style={grid}>
              <NumericField
                allowNegative={false}
                integer
                label="安全库存下限"
                max={5}
                min={0}
                showStepper
                step={1}
                suffix="吨"
                value={stepQty}
                onChange={setStepQty}
              />
            </div>
            <CollapsiblePanel title="平滑折叠明细面板" hint="0fr → 1fr">
              <span>展开收起无硬跳，收起态自动设置 inert 隔离焦点。</span>
            </CollapsiblePanel>
            <WorkspaceTabsPage
              label="经营视角"
              options={[
                { value: 'profit', label: '经营毛利' },
                { value: 'cash', label: '现金占用' },
                { value: 'gap', label: '结算缺口' },
              ]}
              title="经营透视"
              value={tab}
              onChange={setTab}
            >
              <Panel title={tab === 'profit' ? '经营毛利视图' : tab === 'cash' ? '现金占用视图' : '结算缺口视图'}>
                <span>方向感知切换内容：{tab}</span>
              </Panel>
            </WorkspaceTabsPage>
          </div>
        </Panel>
        <Panel title="读取与恢复">
          <LoadingState message="正在读取样例…" />
          <EmptyState title="没有匹配结果" message="可以调整筛选条件。" />
          {retried ? <SuccessState message="样例已重新读取" /> : <ErrorState message="样例读取失败" action={<Button onClick={() => setRetried(true)}>重新读取</Button>} />}
        </Panel>
      </Page>
      <Modal open={open} title="编辑样例" onClose={() => setOpen(false)}>
        <div style={grid}>
          <Field label="弹窗名称" value={query} onChange={setQuery} />
          <ChoiceSelectControl label="类别" ariaLabel="弹窗类别" selectedValues={values} onSelectedValuesChange={setValues} options={options} />
        </div>
        <Button onClick={() => setOpen(false)}>完成示例</Button>
      </Modal>
    </main>
  )
}

createRoot(document.getElementById('root')!).render(<Catalog />)

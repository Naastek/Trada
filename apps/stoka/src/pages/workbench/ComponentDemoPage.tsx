import { Download, Pencil, Plus, Trash2, Upload } from 'lucide-react'
import {
  Button,
  Chip,
  ChipList,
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
  TextAction,
} from '../../components/Primitives'
import { CoverageBadge } from '../../components/CoverageBadge'
import { LensSwitch } from '../../components/LensSwitch'
import { StatusCell } from '../../components/StatusCell'
import { MiniTimeline } from '../../components/MiniTimeline'

export function ComponentDemoPage() {
  return (
    <Page eyebrow="COMPONENTS" title="Stoka 组件样例" description="内部组件检查页，用于快速查看控件、覆盖状态、视角切换和趋势组件。">
      <Stack>
        <Panel title="按钮与动作" hint="页面统一使用 Button / IconButton / TextAction，不手写按钮 class">
          <Stack compact>
            <PageActions>
              <Button icon={<Plus size={15} />} variant="primary">主操作</Button>
              <Button icon={<Download size={15} />}>次操作</Button>
              <Button variant="danger">危险操作</Button>
              <Button disabled icon={<Upload size={15} />}>禁用状态</Button>
            </PageActions>
            <RowActions>
              <IconButton icon={<Pencil size={14} />} label="编辑行" />
              <IconButton icon={<Trash2 size={14} />} label="删除行" />
            </RowActions>
            <PageActions>
              <TextAction icon={<Pencil size={13} />}>编辑</TextAction>
              <TextAction danger icon={<Trash2 size={13} />}>删除</TextAction>
            </PageActions>
          </Stack>
        </Panel>
        <Panel title="表单脚手架" hint="FormGrid + FormSummary + FormActions 组合录入区">
          <FormGrid onSubmit={(event) => event.preventDefault()}>
            <Field label="示例字段" value="" onChange={() => undefined} placeholder="只读样例" disabled />
            <Field label="数量吨" type="number" value="" onChange={() => undefined} disabled />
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
        <Panel title="标签与拆分明细" hint="ChipList / Chip 用于大仓拆分、模板比例等短标签组">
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
        <Panel title="视角与单元格">
          <Stack>
            <LensSwitch value="customer_product" onChange={() => undefined} />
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

import { Download, Pencil, Plus, Trash2, Upload } from 'lucide-react'
import { useState } from 'react'
import {
  Button,
  Checkbox,
  CheckboxField,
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
  Switch,
  SwitchField,
  TextAction,
} from '../../components/Primitives'
import { CoverageBadge } from '../../components/CoverageBadge'
import { StatusCell } from '../../components/StatusCell'
import { MiniTimeline } from '../../components/MiniTimeline'

export function ComponentDemoPage() {
  const [checkboxChecked, setCheckboxChecked] = useState(true)
  const [switchChecked, setSwitchChecked] = useState(true)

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
              <IconButton icon={<Trash2 size={14} />} label="删除行" />
            </RowActions>
            <PageActions>
              <TextAction icon={<Pencil size={13} />}>编辑</TextAction>
              <TextAction danger icon={<Trash2 size={13} />}>删除</TextAction>
            </PageActions>
          </Stack>
        </Panel>
        <Panel title="表单脚手架" titleHint="FormGrid + FormSummary + FormActions 组合录入区">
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

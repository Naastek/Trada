import { Page, Panel } from '../../components/Primitives'
import { CoverageBadge } from '../../components/CoverageBadge'
import { LensSwitch } from '../../components/LensSwitch'
import { StatusCell } from '../../components/StatusCell'
import { MiniTimeline } from '../../components/MiniTimeline'

export function ComponentDemoPage() {
  return (
    <Page eyebrow="COMPONENTS" title="Stoka 组件样例" description="内部组件检查页，用于快速查看覆盖状态、视角切换和趋势组件。">
      <div className="stack">
        <Panel title="覆盖状态">
          <div className="page-actions">
            {[100, 82, 63, 32, 0].map((value) => <CoverageBadge key={value} percent={value} />)}
          </div>
        </Panel>
        <Panel title="视角与单元格">
          <div className="stack">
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
          </div>
        </Panel>
      </div>
    </Page>
  )
}

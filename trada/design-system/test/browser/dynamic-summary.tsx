import { createRoot } from 'react-dom/client'
import { DynamicSummary, SummaryPreferencesProvider } from '@trada/ui/dynamicSummary'
import manifest from '../../../foundation/shared/src/app-manifest.json'
import '@trada/ui/motion.css'
import '@trada/ui/styles.css'

// Real consumer CSS, synthetic metrics, no API or persistent account preferences.
const parameters = new URLSearchParams(location.search)
const app = parameters.get('app') ?? 'expenses'
const entry = manifest.apps.find((item) => item.key === app && item.runtimeEnabled)
if (!entry?.frontend) throw new Error(`Unknown runtime frontend: ${app}`)
const workspace = entry.frontend.workspace.split('/').at(-1)
const styles = import.meta.glob('../../../../frontend/apps/*/src/{App,styles}.css')
const cssName = ['formdesk', 'stoka', 'seal', 'expenses'].includes(app) ? 'App' : 'styles'
const loadStyle = styles[`../../../../frontend/apps/${workspace}/src/${cssName}.css`]
if (!loadStyle) throw new Error(`Missing stylesheet: ${app}`)
await loadStyle()
const count = Math.max(1, Math.min(8, Number(parameters.get('count')) || 5))
const width = Math.max(240, Math.min(1200, Number(parameters.get('container')) || 900))
const items = Array.from({ length: count }, (_, index) => ({
  id: `synthetic-${index}`, label: ['审批中', '已退回', '已拒绝', '已通过', '可见审批', '待复核', '待处理', '其他事项'][index],
  value: index, unit: '笔', active: true,
}))
createRoot(document.getElementById('root')!).render(
  <SummaryPreferencesProvider appId={`qa-${app}`} userId={null}>
    <main data-summary-app={app} style={{ width: `min(${width}px, calc(100% - 32px))`, margin: '16px auto' }}>
      <DynamicSummary title="审批摘要" preferenceKey="regression" items={items} defaultVisibleCount={5} />
    </main>
  </SummaryPreferencesProvider>,
)

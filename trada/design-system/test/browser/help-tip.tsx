import { createRoot } from 'react-dom/client'
import { HelpTip, Panel } from '../../src/surfaces'
import manifest from '../../../foundation/shared/src/app-manifest.json'
import '../../src/styles.css'

// Real shared controls plus each runtime consumer's stylesheet. No business
// API, account, database, or persisted data is used.
const app = new URLSearchParams(location.search).get('app') ?? 'stoka'
const entry = manifest.apps.find((item) => item.key === app && item.runtimeEnabled)
if (!entry?.frontend) throw new Error(`Unknown runtime frontend: ${app}`)
const workspace = entry.frontend.workspace.split('/').at(-1)
const styles = import.meta.glob('../../../../frontend/apps/*/src/{App,styles}.css')
const cssName = ['formdesk', 'stoka', 'seal', 'expenses'].includes(app) ? 'App' : 'styles'
const loadStyle = styles[`../../../../frontend/apps/${workspace}/src/${cssName}.css`]
if (!loadStyle) throw new Error(`Missing stylesheet: ${app}`)
await loadStyle()

createRoot(document.getElementById('root')!).render(
  <main style={{ padding: 24, maxWidth: 560 }}>
    <Panel title="图标入口" titleHint="图标入口说明">
      <HelpTip triggerText="月度进度" label="月度进度说明" content="文字入口说明" />
      <button type="button">其他操作</button>
    </Panel>
  </main>,
)

import { readCssBundle } from './css-test-utils.mjs'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const repoRoot = new URL('../../../', import.meta.url)

async function readRepoFile(path) {
  return readFile(new URL(path, repoRoot), 'utf8')
}

test('design-system documentation has one current source of truth', async () => {
  const [development, uiIndex, designSystem, historicalStrategy, packageReadme] = await Promise.all([
    readRepoFile('trada/docs/development.md'),
    readRepoFile('docs/ui/README.md'),
    readRepoFile('trada/docs/ui/trada-ui-design-system.md'),
    readRepoFile('docs/ui/UI_UNIFICATION_STRATEGY.md'),
    readRepoFile('trada/design-system/README.md'),
  ])

  assert.match(development, /trada-ui-design-system\.md.*UI 唯一规范/)
  assert.match(uiIndex, /UI 规则只有一个当前 source of truth/)
  assert.match(designSystem, /规范状态：Current \/ Normative/)
  assert.match(designSystem, /### 例外治理/)
  assert.match(historicalStrategy, /状态：Historical \/ Superseded/)
  assert.match(packageReadme, /documents the package contract/)
  assert.match(designSystem, /下拉内新增/)
  assert.match(designSystem, /createAction/)
  assert.match(designSystem, /禁止把新增编码成伪选项值/)
  assert.match(packageReadme, /user-maintainable option source[\s\S]*createAction/)
  assert.match(designSystem, /保留表头时使用表内空状态/)
  assert.match(designSystem, /@trada\/ui\/table.*TableEmptyState/)
  assert.match(packageReadme, /renders `TableEmptyState` inside `tbody`/)
  assert.match(designSystem, /整页启动与阻断状态（硬规则）/)
  assert.match(designSystem, /根级状态禁止裸返回/)
  assert.match(designSystem, /同时水平、垂直居中/)
  assert.match(designSystem, /loading -> error\/access denied/)
  assert.match(designSystem, /数据行、底色和分隔线必须始终位于所属 `Panel`/)
  assert.match(designSystem, /禁止只给 `ScrollArea` 外壳设置 `max-height`/)
  assert.match(designSystem, /页面纵向节奏/)
  assert.match(designSystem, /`Page` 强制包裹内容流/)
  assert.match(designSystem, /多余高度只能分给可编辑主体/)
  assert.match(designSystem, /align-content: start/)
  assert.match(designSystem, /刷新定位是硬规则/)
  assert.match(designSystem, /顶层页面、业务 Tab、侧栏记录/)
  assert.match(designSystem, /URLSearchParams.*history\.replaceState/)
  assert.match(designSystem, /manifest 驱动.*app-entrypoints\.test\.mjs/)
  assert.match(designSystem, /工作区 chrome 密度（硬规则）/)
  assert.match(designSystem, /数据时效与同步状态（硬规则）/)
  assert.match(designSystem, /通用 Modal 表单间距（硬规则）/)
  assert.match(designSystem, /表格单元格禁止带「查看」文案/)
  assert.match(designSystem, /Folio 清单表能力/)
  assert.match(designSystem, /detailsSuspended/)
  assert.match(packageReadme, /table inside `ScrollArea` puts `table-viewport` on `viewportClassName`/)
  assert.match(packageReadme, /apps never return a bare state primitive or raw status text at the root/)
})

test('current UI governance follows the runtime-enabled app manifest', async () => {
  const [manifestSource, designSystem, reviewChecklist, regressionChecklist] = await Promise.all([
    readRepoFile('trada/foundation/shared/src/app-manifest.json'),
    readRepoFile('trada/docs/ui/trada-ui-design-system.md'),
    readRepoFile('trada/docs/checklists/PR_REVIEW_CHECKLIST.md'),
    readRepoFile('trada/docs/checklists/REGRESSION_CHECKLIST.md'),
  ])
  const manifest = JSON.parse(manifestSource)
  const activeLabels = manifest.apps.filter((app) => app.runtimeEnabled && app.frontend).map((app) => app.label)
  const currentDocs = [designSystem, reviewChecklist, regressionChecklist].join('\n')

  assert.ok(activeLabels.length > 0)
  for (const label of activeLabels) assert.ok(designSystem.includes(label), `Missing runtime App ${label}`)
  assert.doesNotMatch(currentDocs, /五应用|五个应用|全部 5 个应用|5 个应用/)
  assert.match(reviewChecklist, /manifest 中全部运行应用/)
  assert.match(regressionChecklist, /全部运行应用/)
})

test('runtime app roots use the shared fullscreen state contract', async () => {
  const manifest = JSON.parse(await readRepoFile('trada/foundation/shared/src/app-manifest.json'))
  const appSources = await Promise.all(manifest.apps.filter((app) => app.runtimeEnabled).map((app) => readRepoFile(`${app.frontend.workspace}/src/App.tsx`)))
  const appStyles = await Promise.all([
    readRepoFile('frontend/apps/platform/src/styles.css'),
    readRepoFile('frontend/apps/formdesk/src/App.css'),
    readRepoFile('frontend/apps/stoka/src/App.css'),
    readRepoFile('frontend/apps/seal/src/App.css'),
    readRepoFile('frontend/apps/expenses/src/App.css'),
    readRepoFile('frontend/apps/richer/src/styles.css'),
    readRepoFile('frontend/apps/calculator/src/styles.css'),
    readRepoFile('frontend/apps/folio/src/styles.css'),
    readRepoFile('frontend/apps/buttercheck/src/styles.css'),
  ])
  const [statesSource, authScreensSource, foundation, motion] = await Promise.all([
    readRepoFile('trada/design-system/src/states.tsx'),
    readRepoFile('trada/design-system/src/authScreens.tsx'),
    readCssBundle(new URL('../src/styles/foundation.css', import.meta.url)),
    readRepoFile('trada/design-system/src/motion.css'),
  ])

  for (const source of appSources) assert.match(source, /FullscreenState/)
  for (const css of appStyles) assert.doesNotMatch(css, /(?:^|\n)\s*\.loading-screen\s*[,\{]/)
  assert.match(statesSource, /export function FullscreenState/)
  assert.match(authScreensSource, /login-shell trada-fullscreen-state/)
  assert.match(foundation, /min-height: 100dvh;/)
  assert.match(foundation, /\.trada-fullscreen-state--loading::before/)
  assert.match(motion, /trada-fullscreen-state--loading::before/)
  assert.match(motion, /prefers-reduced-motion: reduce/)
})

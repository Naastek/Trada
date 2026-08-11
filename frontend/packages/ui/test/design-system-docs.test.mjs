import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const repoRoot = new URL('../../../../', import.meta.url)

async function readRepoFile(path) {
  return readFile(new URL(path, repoRoot), 'utf8')
}

test('design-system documentation has one current source of truth', async () => {
  const [development, uiIndex, designSystem, historicalStrategy, packageReadme] = await Promise.all([
    readRepoFile('docs/development.md'),
    readRepoFile('docs/ui/README.md'),
    readRepoFile('docs/ui/trada-ui-design-system.md'),
    readRepoFile('docs/ui/UI_UNIFICATION_STRATEGY.md'),
    readRepoFile('frontend/packages/ui/README.md'),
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
})

test('current UI governance follows the runtime-enabled app manifest', async () => {
  const [manifestSource, designSystem, reviewChecklist, regressionChecklist] = await Promise.all([
    readRepoFile('packages/shared/src/app-manifest.json'),
    readRepoFile('docs/ui/trada-ui-design-system.md'),
    readRepoFile('docs/checklists/PR_REVIEW_CHECKLIST.md'),
    readRepoFile('docs/checklists/REGRESSION_CHECKLIST.md'),
  ])
  const manifest = JSON.parse(manifestSource)
  const activeLabels = manifest.apps.filter((app) => app.runtimeEnabled && app.frontend).map((app) => app.label)
  const currentDocs = [designSystem, reviewChecklist, regressionChecklist].join('\n')

  assert.equal(activeLabels.length, 6)
  for (const label of activeLabels) assert.match(designSystem, new RegExp(`\\b${label}\\b`))
  assert.doesNotMatch(currentDocs, /五应用|五个应用|全部 5 个应用|5 个应用/)
  assert.match(reviewChecklist, /全部 6 个应用/)
  assert.match(regressionChecklist, /六应用/)
})

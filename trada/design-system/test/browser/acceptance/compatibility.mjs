import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { repoRoot, sha256 } from './runtime.mjs'

export async function replay(run) {
  const manifest = JSON.parse(await readFile(resolve(repoRoot, 'trada/foundation/shared/src/app-manifest.json'), 'utf8'))
  const all = manifest.apps.filter(app => app.runtimeEnabled && app.frontend)
  const requested = run.options.apps?.split(',')
  if (requested) assert.ok(requested.every(key => all.some(app => app.key === key)), 'Unknown App key')
  const apps = all.filter(app => !requested || requested.includes(app.key))
  const baselineBytes = await readFile(resolve(run.options.baseline)), baseline = JSON.parse(baselineBytes)
  assert.equal(baseline.length, all.length * 2, 'Baseline must cover every runtime App at both widths')
  const expected = new Map(baseline.map(item => [`${item.app}:${item.width}`, item]))
  const service = await run.startVite(), measurements = []
  const suite = { suite: 'compatibility', expectedCases: apps.length * 2, baselineSha256: sha256(baselineBytes), limitations: ['Synthetic shared-control catalog with real App CSS; no authentication or complete App workflow.', 'Historical CSS comparison is sensitive to browser/font/platform changes; differences fail explicitly.'] }
  run.report.suites.push(suite)
  try {
    for (const app of apps) for (const width of [1366, 390]) {
      await run.runCase({ suite: 'compatibility', app: app.key, width, reducedMotion: 'reduce' }, async (context, result) => {
        await run.guard(context, [service.origin], result)
        const page = await context.newPage()
        await page.goto(`${service.origin}/design-system.html?app=${app.key}`, { waitUntil: 'networkidle' })
        await page.locator('[data-catalog-app]').waitFor(); await page.evaluate(() => document.fonts.ready); await run.environment(page, result)
        const values = await page.evaluate(() => {
          const selectors = ['.primary-button', '.secondary-button', '.danger-button', '.choice-select-trigger', '.choice-select-trigger[disabled]', '.choice-select-trigger[aria-invalid="true"]', '.trada-search-field', '.field input', '.panel', '.error-message', '.workspace-header']
          const properties = ['color', 'backgroundColor', 'borderColor', 'borderRadius', 'borderWidth', 'fontFamily', 'fontSize', 'lineHeight', 'padding', 'height', 'boxShadow']
          return Object.fromEntries(selectors.map(selector => {
            const element = document.querySelector(selector)
            if (!element) return [selector, null]
            const style = getComputedStyle(element)
            return [selector, Object.fromEntries(properties.map(property => [property, style[property]]))]
          }))
        })
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1)
        const observed = { app: app.key, width, measurements: values, overflow, errors: [] }
        measurements.push(observed)
        assert.ok(expected.has(`${app.key}:${width}`), 'Baseline case missing')
        assert.deepEqual(observed, expected.get(`${app.key}:${width}`), 'Computed CSS differs from the controlled historical baseline')
        assert.equal(overflow, false)
        result.checks.push('computed-css-matches-historical-baseline', 'no-horizontal-overflow')
        await page.getByRole('combobox', { name: '筛选类别', exact: true }).focus(); await page.keyboard.press('Enter')
        await page.getByRole('option', { name: '样例乙', exact: true }).click()
        assert.match(await page.getByRole('combobox', { name: '筛选类别', exact: true }).innerText(), /样例乙/)
        await page.getByRole('button', { name: '打开示例弹窗', exact: true }).click(); await page.getByRole('dialog', { name: '编辑样例' }).waitFor()
        await page.keyboard.press('Escape'); await page.getByRole('dialog', { name: '编辑样例' }).waitFor({ state: 'hidden' })
        assert.equal(await page.getByRole('button', { name: '打开示例弹窗', exact: true }).evaluate(element => document.activeElement === element), true)
        await page.getByRole('button', { name: '重新读取', exact: true }).click(); await page.getByText('样例已重新读取', { exact: true }).waitFor()
        result.checks.push('keyboard-choice', 'modal-escape-focus-return', 'error-retry')
        await run.capture(page, `compatibility-${app.key}-${width}`)
      })
    }
  } finally { await writeFile(resolve(run.output, 'compatibility-measurements.json'), `${JSON.stringify(measurements, null, 2)}\n`); await service.close() }
  assert.equal(run.report.cases.filter(item => item.suite === 'compatibility').length, suite.expectedCases)
}

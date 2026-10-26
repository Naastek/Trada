import { SAMPLE_ROWS } from './fixtures/catalog'
import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { ThemeProvider, THEME_PRESETS, isThemeId, type ThemeId, type ThemeScheme } from '../../src/theme'
import manifest from '../../../foundation/shared/src/app-manifest.json'
import { Button } from '../../src/controls'
import { Field, FormGrid } from '../../src/form'
import { Page, Panel, Modal, ModalActions, useConfirmDialog } from '../../src/surfaces'
import { DynamicSummary } from '../../src/dynamicSummary'
import { FolioCatalogTable } from '../../../../frontend/apps/folio/src/FolioCatalogTable'
import type { Catalog, FolioRecord } from '../../../../frontend/apps/folio/src/api'
import { matchesStatusScope, type FolioSort, type FolioStatusScope } from '../../../../frontend/apps/folio/src/folioTable'
import '../../src/motion.css'
import '../../src/styles.css'
import './synthesis.css'

const params = new URLSearchParams(location.search)
const app = manifest.apps.find(item => item.key === params.get('app') && item.runtimeEnabled) ?? manifest.apps.find(item => item.key === 'folio')!
const workspace = app.frontend!.workspace.split('/').at(-1)
const appStyles = import.meta.glob('../../../../frontend/apps/*/src/{App,styles}.css')
const cssName = ['formdesk', 'stoka', 'seal', 'expenses'].includes(app.key) ? 'App' : 'styles'
await appStyles[`../../../../frontend/apps/${workspace}/src/${cssName}.css`]?.()

// Synthetic, in-memory task fixture. No auth, API, persistent data or financial writes.
const catalog: Catalog = { key: 'groups', label: '往来集团', nameField: '集团名称', fields: [{ name: '集团名称', type: 'text', required: true }] }
const initial: FolioRecord[] = SAMPLE_ROWS.map(row => ({
  id: row.id, kind: 'groups', code: row.code, fields: { 集团名称: row.name, 资料状态: row.status }, version: 1,
  createdAt: '', updatedAt: '', syncStatus: 'synced', availability: 'available', readonlyFields: [],
}))
const directions = [['current', '当前基线'], ['arc', 'Arc 方向'], ['ant', 'Ant 方向'], ['carbon', 'Carbon 方向'], ['trada', 'Trada 融合']] as const
function Fixture() {
  useEffect(() => { performance.mark('synthesis-ready') }, [])
  const [theme, setTheme] = useState<ThemeId>(isThemeId(params.get('theme')) ? params.get('theme') as ThemeId : 'turquoise')
  const [scheme, setScheme] = useState<ThemeScheme>(params.get('scheme') === 'dark' ? 'dark' : 'light')
  const { confirm, confirmDialog } = useConfirmDialog()
  const [direction, setDirection] = useState(new URLSearchParams(location.search).get('direction') ?? 'trada')
  const [rows, setRows] = useState(initial)
  const [query, setQuery] = useState('')
  const [scope, setScope] = useState<FolioStatusScope>('all')
  const [sort, setSort] = useState<FolioSort | null>(null)
  const [selected, setSelected] = useState<FolioRecord | null>(null)
  const [name, setName] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [fail, setFail] = useState(false)
  const [notice, setNotice] = useState('')
  const [evidence, setEvidence] = useState(false)
  const filtered = rows.filter(row => String(row.fields['集团名称']).includes(query) && matchesStatusScope(row.fields, scope)).toSorted((a, b) => sort ? (sort.direction === 'asc' ? 1 : -1) * String(a.fields[sort.field] ?? a.code).localeCompare(String(b.fields[sort.field] ?? b.code), 'zh-CN') : 0)
  async function close() {
    if (busy || (selected && name !== selected.fields['集团名称'] && !(await confirm({ title: '放弃示例修改', message: '本页修改尚未保存。', confirmLabel: '放弃修改' })))) return
    setSelected(null); setError('')
  }
  async function save() {
    if (busy || !selected) return
    if (!name.trim()) { setError('请填写集团名称。'); document.getElementById('fixture-name')?.focus(); return }
    setBusy(true); setError('')
    await new Promise(resolve => setTimeout(resolve, 600))
    if (fail) setError('示例保存失败，修改仍保留，请重试。')
    else { setRows(current => current.map(row => row.id === selected.id ? { ...row, fields: { ...row.fields, 集团名称: name } } : row)); setNotice('示例资料已更新，仅本页内存有效。'); setSelected(null) }
    setBusy(false)
  }
  return <ThemeProvider theme={theme} scheme={scheme} onThemeChange={setTheme}><div className="synthesis" data-reference={direction}>
    <aside className="synthesis-sidebar"><strong>{app.label}</strong><span>设计系统比较</span><div aria-current="page">往来集团</div><p>合成资料<br />无服务端写入</p></aside>
    <main>
      <Page title="往来集团" showTitle action={<a href="./ant-comparison.html">原生 Ant 功能比较</a>}>
        <div className="synthesis-reference" aria-label="视觉方向">{directions.map(([key, label]) => <Button key={key} disabled={scheme === 'dark' && key !== 'trada'} variant={direction === key ? 'primary' : 'secondary'} aria-pressed={direction === key} onClick={() => setDirection(key)}>{label}</Button>)}</div>
        <div className="synthesis-reference" aria-label="主题与明暗样例">{THEME_PRESETS.map(preset => <Button key={preset.id} aria-pressed={theme === preset.id} onClick={() => setTheme(preset.id)}>{preset.label}</Button>)}<Button onClick={() => { setScheme(scheme === 'light' ? 'dark' : 'light'); setDirection('trada') }}>{scheme === 'light' ? '查看深色' : '查看亮色'}</Button></div>
        <p className="synthesis-note">视觉方向示意，使用同一 Trada 任务组件；不代表三家原生组件的功能实测。当前基线保留 Trada 几何与品牌，融合版展示新增反馈。</p>
        <DynamicSummary preferenceKey="synthetic-compare" items={[{ id: 'records', label: '当前资料', value: rows.length, unit: '条' }, { id: 'pending', label: '待核对金额', value: '48.00', unit: '元', state: 'unknown', statusLabel: '以原件为准', onClick: () => setEvidence(true) }]} />
        <Panel title="资料清单">
          <FolioCatalogTable catalog={catalog} query={query} onQueryChange={setQuery} statusScope={scope} onStatusScopeChange={setScope} onResetFilters={() => { setQuery(''); setScope('all') }} sort={sort} onSort={field => setSort(current => ({ field, direction: current?.field === field && current.direction === 'asc' ? 'desc' : 'asc' }))}
            rows={filtered} emptyKind={filtered.length ? null : 'filtered'} disabled={busy} onOpen={row => { setSelected(row); setName(String(row.fields['集团名称'])); setError('') }}
            renderCell={(row, column) => column === 'code' ? row.code : column === 'sync' ? '已同步' : String(row.fields[column] ?? '—')} />
        </Panel>
        <p role="status">{notice}</p>
        <Panel title="原件核对"><div className="synthesis-evidence">
          <button type="button" aria-pressed={evidence} onClick={() => setEvidence(true)}>金额 ¥48.00 · 查看原文</button>
          <div className="synthesis-document" tabIndex={-1} id="fixture-document"><span>示例交通票据 · 第 1 页</span><p>合计金额 <button type="button" aria-label="原文金额 48.00，返回金额字段" className={evidence ? 'is-selected' : ''} onClick={() => { setEvidence(false); document.querySelector<HTMLButtonElement>('.synthesis-evidence > button')?.focus() }}>¥48.00</button></p><small>原件定位示意，不代表新增识别能力。</small></div>
        </div></Panel>
      </Page>
    </main>
    <Modal open={Boolean(selected)} title="编辑往来集团" onClose={() => void close()}>
      <FormGrid noValidate onSubmit={event => { event.preventDefault(); void save() }}>
        <Field id="fixture-name" label="集团名称" required value={name} onChange={setName} error={error} description="名称来自本页合成资料。" disabled={busy} />
        <Button aria-pressed={fail} onClick={() => setFail(!fail)}>模拟失败：{fail ? '开启' : '关闭'}</Button>
        <ModalActions><Button type="submit" variant="primary" loading={busy} loadingLabel="正在保存…">保存资料</Button><Button disabled={busy} onClick={() => void close()}>取消</Button></ModalActions>
      </FormGrid>
    </Modal>
    {confirmDialog}
  </div></ThemeProvider>
}
const root = createRoot(document.getElementById('root')!)
root.render(<Fixture />)
if (import.meta.hot) import.meta.hot.dispose(() => root.unmount())

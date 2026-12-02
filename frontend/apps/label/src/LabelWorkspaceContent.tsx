import { lazy, Suspense, useMemo } from 'react'
import { useIdleChunkPreload } from '@trada/ui/chunkPreload'
import { createPortal } from 'react-dom'
import { Copy, Plus, Printer, Save, Trash2 } from 'lucide-react'
import { ScrollArea } from '@trada/ui/scrollArea'
import { Button, CopyButton, HoldConfirmButton, SegmentedControl, TextAction } from '@trada/ui/controls'
import { CheckboxField, Field, FormGrid, NumericField, SelectField, TextAreaControl } from '@trada/ui/form'
import { PageActions } from '@trada/ui/layout'
import { Modal, ModalActions, Page } from '@trada/ui/surfaces'
import { ErrorState, InlineStatus, LoadingState } from '@trada/ui/states'
import { TOAST_EVENT } from './api'
import { kindNames, makeField, makeTemplate, templatePlan, type Catalog, type Kind, type LabelContent, type LabelField, type Template } from './model'

type TemplatePlan = ReturnType<typeof templatePlan>
import { LabelPreview } from './LabelPreview'
import { FieldActions } from './FieldActions'
import { SourceField } from './SourceField'

const loadFolioRecordEditorModal = () =>
  import('../../../integrations/folioCatalog').then((mod) => ({ default: mod.FolioRecordEditorModal }))
const FolioRecordEditorModal = lazy(loadFolioRecordEditorModal)

const borderOptions = [['solid', '实线框'], ['dashed', '虚线框'], ['dotted', '点线框'], ['double', '双线框'], ['none', '无边框']] as const

export interface LabelFolioEditorState {
  recordId: string | null
  initialFields?: Record<string, unknown>
  initialTab?: 'details' | 'contacts' | 'history'
  targetFieldId?: string
}

export interface LabelWorkspaceContentProps {
  busy: boolean
  dirty: boolean
  printing: boolean
  sessionExpired: boolean
  error: string
  printError: string
  printRequestError: string
  catalogBusy: boolean
  catalogError: string
  catalog: Catalog
  template: Template
  current: LabelContent
  allContents: LabelContent[]
  activeIndex: number
  plan: TemplatePlan
  quantityError: string
  saveDateError: boolean
  mobilePane: 'split' | 'edit' | 'preview'
  addKind: Kind
  copyCount: string
  outputOpen: boolean
  removeOpen: boolean
  printAuthorized: boolean
  folioEditor: LabelFolioEditorState | null
  onSave: () => void
  onOpenOutput: () => void
  onCloseOutput: () => void
  onPrintLabels: () => void
  onSetMobilePane: (pane: 'split' | 'edit' | 'preview') => void
  onSetOverflow: (overflow: boolean) => void
  onSetActiveIndex: (index: number) => void
  onChangeTemplate: (next: Template) => void
  onChangeCurrent: (next: LabelContent) => void
  onUpdateField: (id: string, patch: Partial<LabelField>) => void
  onMoveField: (index: number, direction: number) => void
  onSelectSource: (field: LabelField, sourceId: string) => void
  onAddSample: (copy: boolean, count?: number) => void
  onRemoveSample: () => void
  onSetRemoveOpen: (open: boolean) => void
  onSetAddKind: (kind: Kind) => void
  onSetCopyCount: (count: string) => void
  onRefreshCatalog: () => Promise<Catalog | null>
  onSetFolioEditor: (editor: LabelFolioEditorState | null) => void
  onFolioEditorClose: () => void
  onFolioEditorSaved: (record: { id: string }) => void
}

export function LabelWorkspaceContent({
  busy,
  dirty,
  printing,
  sessionExpired,
  error,
  printError,
  printRequestError,
  catalogBusy,
  catalogError,
  catalog,
  template,
  current,
  allContents,
  activeIndex,
  plan,
  quantityError,
  saveDateError,
  mobilePane,
  addKind,
  copyCount,
  outputOpen,
  removeOpen,
  printAuthorized,
  folioEditor,
  onSave,
  onOpenOutput,
  onCloseOutput,
  onPrintLabels,
  onSetMobilePane,
  onSetOverflow,
  onSetActiveIndex,
  onChangeTemplate,
  onChangeCurrent,
  onUpdateField,
  onMoveField,
  onSelectSource,
  onAddSample,
  onRemoveSample,
  onSetRemoveOpen,
  onSetAddKind,
  onSetCopyCount,
  onRefreshCatalog,
  onSetFolioEditor,
  onFolioEditorClose,
  onFolioEditorSaved,
}: LabelWorkspaceContentProps) {
  const preloadItems = useMemo(
    () => [{ key: 'folio-record-editor', load: loadFolioRecordEditorModal, priority: 1 }],
    [],
  )
  useIdleChunkPreload({ enabled: true, items: preloadItems })

  return (
    <>
      <Page title="Label 画布编辑台" className="label-page" action={<PageActions>{busy ? <InlineStatus status="saving" message="正在保存…" /> : dirty ? <InlineStatus status="idle" message="未保存" /> : null}<Button icon={<Save size={15} />} disabled={busy || saveDateError || !plan.valid} onClick={onSave} loading={busy}>保存</Button><Button icon={<Printer size={15} />} variant="primary" disabled={sessionExpired || printing} onClick={onOpenOutput}>打印 / 导出 PDF</Button></PageActions>}>
        {error && <ErrorState message={error} />}
        <section className="label-layout-toolbar" aria-label="A4 版式">
          <div className="label-layout-grid"><FormGrid onSubmit={e => e.preventDefault()}>
            <SelectField label="方向" value={template.layout.landscape ? 'landscape' : 'portrait'} sortOptions={false} options={[{ value: 'portrait', label: '纵向' }, { value: 'landscape', label: '横向' }]} onChange={value => onChangeTemplate({ ...template, layout: { ...template.layout, landscape: value === 'landscape' } })} />
            <NumericField allowNegative={false} integer min={25} max={200} showStepper step={5} label={template.layout.columns === undefined ? '标签缩放（%）' : '文字大小（%）'} suffix="%" value={template.layout.scale} onChange={() => undefined} onValueChange={num => { if (num !== null) onChangeTemplate({ ...template, layout: { ...template.layout, scale: num } }) }} />

            {([['columns', '列数', '列'], ['rows', '行数', '行']] as const).map(([key, label, unit]) => <NumericField key={key} allowNegative={false} integer min={1} max={10} showStepper step={1} label={label} suffix={unit} value={template.layout[key] ?? plan[key]} onChange={() => undefined} onValueChange={num => { if (num !== null) onChangeTemplate({ ...template, layout: { ...template.layout, columns: template.layout.columns ?? plan.columns, rows: template.layout.rows ?? plan.rows, [key]: num } }) }} />)}
            {([['margin', '四边留白（mm）', 30], ['gap', '标签间距（mm）', 20]] as const).map(([key, label, maxVal]) => <NumericField key={key} allowNegative={false} min={0} max={maxVal} showStepper step={1} label={label} suffix="mm" value={template.layout[key]} onChange={() => undefined} onValueChange={num => { if (num !== null) onChangeTemplate({ ...template, layout: { ...template.layout, [key]: num } }) }} />)}
            <SelectField label="标签边框" value={template.layout.border ?? 'solid'} sortOptions={false} options={borderOptions.map(([value, label]) => ({ value, label }))} onChange={border => onChangeTemplate({ ...template, layout: { ...template.layout, border: border as Template['layout']['border'] } })} />
          </FormGrid></div>
          <div className="label-cutting-settings">
            <CheckboxField label="圆角边框" checked={template.layout.rounded ?? false} disabled={template.layout.border === 'none'} onCheckedChange={rounded => onChangeTemplate({ ...template, layout: { ...template.layout, rounded } })} />
            <CheckboxField label="显示裁切参考线" checked={template.layout.cropMarks ?? false} onCheckedChange={cropMarks => onChangeTemplate({ ...template, layout: { ...template.layout, cropMarks } })} />
            {template.layout.gap < 3 && <p>当前间距不足 3 mm，裁切空间较窄。</p>}
            {(template.layout.gap < 3 || template.layout.margin < 3) && <Button onClick={() => onChangeTemplate({ ...template, layout: { ...template.layout, gap: Math.max(3, template.layout.gap), margin: Math.max(3, template.layout.margin) } })}>留出裁切空间</Button>}
          </div>
          <Button onClick={() => onChangeTemplate({ ...template, layout: { ...template.layout, margin: 10, gap: 3, scale: 100 } })}>恢复默认留白与文字</Button>
          {template.layout.columns === undefined && <p>{`旧版固定尺寸：${(template.layout.width * template.layout.scale / 100).toFixed(1)} × ${(template.layout.height * template.layout.scale / 100).toFixed(1)} mm；修改行列后按 A4 等分。`}</p>}
        </section>
        <div className="label-mobile-pane-bar">
          <SegmentedControl ariaLabel="窄屏视图切换" mode="group" options={[{ value: 'split', label: '上下同览' }, { value: 'edit', label: '仅编辑' }, { value: 'preview', label: '仅预览' }]} value={mobilePane} onChange={onSetMobilePane} />
        </div>
        <div className="label-workspace" data-mobile-pane={mobilePane}>
          <section className="label-preview" aria-label="打印预览">
            {printError && <ErrorState message={printError} />}
            <LabelPreview template={template} onOverflow={onSetOverflow} activeIndex={activeIndex} onSelect={onSetActiveIndex} />
            <div className="label-canvas-footer">
              <span>{plan.previewValid ? `${plan.total} 张，${plan.pages} 页` : ''}</span>
            </div>
          </section>
          <ScrollArea as="section" className="label-editors-scroll-area" viewportClassName="label-editors" aria-label="当前样品编辑">
            <SegmentedControl ariaLabel="标签内容模式" className="label-modes" mode="group" options={[{ value: 'different', label: '每张不同' }, { value: 'same', label: '相同内容密铺' }]} value={template.contentMode ?? 'same'} onChange={mode => { onChangeTemplate({ ...template, contentMode: mode, layout: mode === 'different' && quantityError ? { ...template.layout, copies: 1 } : template.layout }); onSetActiveIndex(0) }} />
            {(template.contentMode ?? 'same') === 'same' ? <><CheckboxField label="密铺一页" checked={template.layout.fillPage} onCheckedChange={fillPage => onChangeTemplate({ ...template, layout: { ...template.layout, fillPage, copies: fillPage && quantityError ? 1 : template.layout.copies } })} />{!template.layout.fillPage && <NumericField allowNegative={false} integer min={1} max={500} showStepper step={1} label="打印数量" suffix="张" value={template.layout.copies} onChange={() => undefined} onValueChange={num => { if (num !== null) onChangeTemplate({ ...template, layout: { ...template.layout, copies: num } }) }} />}</> : null}
            {template.contentMode === 'different' && <div className="label-samples">
              <SelectField label="当前样品" value={String(activeIndex)} sortOptions={false} options={allContents.map((c, i) => ({ value: String(i), label: `${i + 1}. ${c.fields.find(f => f.kind === 'title')?.value || '未命名样品'}` }))} onChange={value => onSetActiveIndex(Number(value))} />
              <div className="label-sample-actions"><Button icon={<Plus size={14} />} disabled={allContents.length >= 50} onClick={() => onAddSample(false)}>新建样品</Button><Button aria-label="复制当前样品" icon={<Copy size={14} />} disabled={allContents.length >= 50} onClick={() => onAddSample(true)}>复制</Button><Button variant="danger-subtle" aria-label="删除当前样品" icon={<Trash2 size={14} />} disabled={allContents.length <= 1} onClick={() => onSetRemoveOpen(true)}>删除</Button></div>
            </div>}

            <div className="label-sample-actions"><Button loading={catalogBusy} disabled={printing} onClick={() => void onRefreshCatalog()}>刷新主体和联系人</Button><Button icon={<Plus size={14} />} disabled={printing} onClick={() => onSetFolioEditor({ recordId: null })}>新建主体</Button></div>
            {catalogError && <ErrorState message={catalogError} action={<Button onClick={() => void onRefreshCatalog()}>重试</Button>} />}
            <div className="label-field-columns" aria-hidden="true"><span>字段</span><span>内容</span></div>
            <div className="label-fields">{current.fields.map((field, index) => {
              const linkedSampleEntityId = field.kind === 'contact' && !field.sourceId
                ? current.fields.find(f => (f.kind === 'company' || f.kind === 'manufacturer') && f.sourceId && catalog.entities.some(e => e.id === f.sourceId))?.sourceId
                : undefined
              return <section className={`label-field${field.kind === 'expiry' ? '' : ' label-field--simple'}`} key={field.id} aria-label={`${kindNames[field.kind]}字段`}>
                <div className="label-field-head"><Field label={`${kindNames[field.kind]}字段名称`} labelVisibility="hidden" value={field.label} maxLength={80} onChange={label => onUpdateField(field.id, { label })} /></div>
                <FormGrid onSubmit={e => e.preventDefault()}>
                  {['company', 'manufacturer', 'contact'].includes(field.kind) ? <SourceField label={field.label} value={field.value} sourceId={field.sourceId} onChange={value => onUpdateField(field.id, { value, sourceId: undefined, sourceVersion: undefined })} options={(field.kind === 'contact' ? catalog.contacts.map(r => ({ value: r.id, label: `${catalog.entities.find(e => e.id === r.entityId)?.code?.trim() || '待编号'}，${r.name}${r.role ? `（${r.role}）` : ''} ${r.phone}，${catalog.entities.find(e => e.id === r.entityId)?.name ?? ''}` })) : catalog.entities.filter(r => field.kind !== 'company' || r.roles?.includes('我方') || r.usage.includes('我方主体')).map(r => ({ value: r.id, label: `${r.code?.trim() || '待编号'}，${r.name}` }))).concat(field.sourceId && !(field.kind === 'contact' ? catalog.contacts : catalog.entities).some(r => r.id === field.sourceId) ? [{ value: field.sourceId, label: `${field.value}（不可用）` }] : [])} onSelect={value => onSelectSource(field, value)} /> : field.kind === 'expiry' ? <><SelectField label="有效期方式" value={current.expiry.mode} sortOptions={false} options={[{ value: 'duration', label: '按保质期计算' }, { value: 'date', label: '直接填写到期日期' }]} onChange={mode => onChangeCurrent({ ...current, expiry: { ...current.expiry, mode: mode as 'duration' | 'date' } })} />{current.expiry.mode === 'date' ? <Field label="到期日期" type="date" value={current.expiry.date} onChange={date => onChangeCurrent({ ...current, expiry: { ...current.expiry, date } })} /> : <><NumericField allowNegative={false} integer label="保质期" value={current.expiry.amount} onChange={() => undefined} onValueChange={num => { if (num !== null) onChangeCurrent({ ...current, expiry: { ...current.expiry, amount: num } }) }} /><SelectField label="保质期单位" value={current.expiry.unit} sortOptions={false} options={[{ value: 'days', label: '天' }, { value: 'months', label: '个月' }, { value: 'years', label: '年' }]} onChange={unit => onChangeCurrent({ ...current, expiry: { ...current.expiry, unit: unit as Template['expiry']['unit'] } })} /></>}</> : ['notes', 'custom'].includes(field.kind) ? <TextAreaControl aria-label={field.label} value={field.value} rows={1} maxLength={2000} onChange={event => onUpdateField(field.id, { value: event.target.value })} /> : <Field label={field.label} labelVisibility="hidden" value={field.value} type={field.kind === 'productionDate' ? 'date' : 'text'} maxLength={2000} onChange={value => onUpdateField(field.id, { value })} />}
                </FormGrid>
                <FieldActions label={field.label} first={index === 0} last={index === current.fields.length - 1} onMove={direction => onMoveField(index, direction)} onRemove={() => onChangeCurrent({ ...current, fields: current.fields.filter(f => f.id !== field.id), expiry: field.kind === 'expiry' ? makeTemplate().expiry : current.expiry })} />
                {['company', 'manufacturer', 'contact'].includes(field.kind) && field.sourceId ? (() => { const entityId = field.kind === 'contact' ? catalog.contacts.find(row => row.id === field.sourceId)?.entityId : field.sourceId; const entity = catalog.entities.find(row => row.id === entityId); const code = entity?.code?.trim(); return <span className="label-field-summary">{field.kind === 'contact' ? '所属主体 Folio 编号' : 'Folio 资料编号'}：{code || (entity ? '待编号' : '资料读取失败')}{code ? <> <CopyButton iconOnly value={code} label={`复制 ${code}`} /></> : null}{entity ? <> <TextAction disabled={printing} onClick={() => onSetFolioEditor({ recordId: entity.id, initialTab: field.kind === 'contact' ? 'contacts' : 'details', targetFieldId: field.id })}>{field.kind === 'contact' ? '维护联系人' : '维护资料'}</TextAction></> : null}</span> })() : null}
                {field.kind === 'company' && !field.sourceId ? <span className="label-field-summary"><TextAction disabled={printing} onClick={() => onSetFolioEditor({ recordId: null, initialFields: { 角色: ['我方'] }, targetFieldId: field.id })}>新建我方主体</TextAction></span> : null}
                {field.kind === 'manufacturer' && !field.sourceId ? <span className="label-field-summary"><TextAction disabled={printing} onClick={() => onSetFolioEditor({ recordId: null, initialFields: { 角色: ['供应商'], 供应商细分: ['货品'] }, targetFieldId: field.id })}>新建生产商</TextAction></span> : null}
                {linkedSampleEntityId ? <span className="label-field-summary"><TextAction disabled={printing} onClick={() => onSetFolioEditor({ recordId: linkedSampleEntityId, initialTab: 'contacts', targetFieldId: field.id })}>维护主体联系人</TextAction></span> : null}
                {['company', 'manufacturer', 'contact'].includes(field.kind) && field.sourceId && (field.kind === 'contact' ? catalog.contacts : catalog.entities).some(r => r.id === field.sourceId && r.version !== field.sourceVersion) && <span className="label-field-summary"><TextAction onClick={() => onSelectSource(field, field.sourceId!)}>更新所选资料</TextAction></span>}
                {field.kind === 'expiry' && current.expiry.mode === 'duration' && <div className="label-field-summary">{`${current.expiry.amount} ${current.expiry.unit === 'days' ? '天' : current.expiry.unit === 'months' ? '个月' : '年'}`}</div>}
              </section>
            })}</div>
            <div className="label-add"><SelectField label="添加字段" value={addKind} options={(Object.keys(kindNames) as Kind[]).filter(k => k === 'custom' || !current.fields.some(f => f.kind === k)).map(k => ({ value: k, label: kindNames[k] }))} onChange={value => onSetAddKind(value as Kind)} /><Button icon={<Plus size={15} />} disabled={current.fields.length >= 40 || !addKind || (addKind !== 'custom' && current.fields.some(f => f.kind === addKind))} onClick={() => { onChangeCurrent({ ...current, fields: [...current.fields, makeField(addKind)] }); onSetAddKind('custom') }}>添加字段</Button></div>

            {template.contentMode === 'different' && <section className="label-copy-section" aria-label="复制当前内容"><strong>复制当前内容</strong>
              <div className="label-batch"><NumericField allowNegative={false} integer min={1} max={Math.max(1, 50 - allContents.length)} showStepper step={1} label="新增份数" suffix="份" value={copyCount} onChange={onSetCopyCount} /><Button icon={<Copy size={14} />} disabled={!Number.isInteger(Number(copyCount)) || Number(copyCount) < 1 || allContents.length + Number(copyCount) > 50} onClick={() => onAddSample(true, Number(copyCount))}>批量复制当前样品</Button></div>
            </section>}
          </ScrollArea>
        </div>
      </Page>
      <Modal mobilePresentation="sheet" title="打印 / 导出 PDF" open={outputOpen} onClose={onCloseOutput}>
        <p>{`A4 ${template.layout.landscape ? '横向' : '纵向'}，${plan.columns} 列 × ${plan.rows} 行，${plan.total} 张，${plan.pages} 页`}</p>
        <p>{`四边留白 ${template.layout.margin} mm，间距 ${template.layout.gap} mm，${borderOptions.find(([value]) => value === (template.layout.border ?? 'solid'))?.[1]}${template.layout.border !== 'none' && template.layout.rounded ? '，圆角' : ''}，不打印裁切参考线`}</p>
        <p>系统打印请选择 A4、实际大小（100%），不叠加页边距，并关闭页眉页脚。选择“另存为 PDF”可保存文件。</p>
        {printing && <LoadingState variant="inline" motif="document" message="正在校验资料并准备打印…" />}
        {printError && <ErrorState message={printError} />}
        {printRequestError && <ErrorState message={printRequestError} />}
        <ModalActions><Button onClick={onCloseOutput}>返回编辑</Button><Button variant="primary" icon={<Printer size={15} />} loading={printing} disabled={Boolean(printError) || printing || sessionExpired} onClick={onPrintLabels}>打印 / 导出 PDF</Button></ModalActions>
      </Modal>
      <Modal title="删除当前样品" open={removeOpen} onClose={() => onSetRemoveOpen(false)}><p>将移除样品 {activeIndex + 1} 的内容，其余样品保留。</p><ModalActions><Button onClick={() => onSetRemoveOpen(false)}>取消</Button><HoldConfirmButton variant="danger" onConfirm={onRemoveSample}>删除样品</HoldConfirmButton></ModalActions></Modal>
      {folioEditor ? (
        <Suspense fallback={null}>
          <FolioRecordEditorModal
            open={Boolean(folioEditor)}
            catalogKey="entities"
            recordId={folioEditor.recordId}
            initialFields={folioEditor.initialFields}
            initialTab={folioEditor.initialTab}
            toastEventName={TOAST_EVENT}
            onClose={onFolioEditorClose}
            onSaved={onFolioEditorSaved}
          />
        </Suspense>
      ) : null}
      {printAuthorized && !sessionExpired ? createPortal(<div className="label-print-root" data-print-authorized="true"><style>{`@page { size: A4 ${template.layout.landscape ? 'landscape' : 'portrait'}; margin: 0; }`}</style><LabelPreview template={template} print /></div>, document.body) : null}
    </>
  )
}

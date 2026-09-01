import { DndContext, KeyboardSensor, PointerSensor, closestCenter, useDraggable, useDroppable, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core'
import { Pencil, Plus, Save, Trash2 } from 'lucide-react'
import { useRef, useState, type SetStateAction } from 'react'
import { Button, TextAction } from '@trada/ui/controls'
import { Checkbox } from '@trada/ui/checkbox'
import { Field, FormGrid, SelectField, TextAreaField } from '@trada/ui/form'
import { Modal, ModalActions, useConfirmDialog } from '@trada/ui/surfaces'
import { EmptyState, ErrorState } from '@trada/ui/states'
import { deleteItemType, isRuleWritePartialFailure, saveItemType, type ItemType, type RuleCategory } from '../api/client'
import { persistItemTypeMove } from './itemTypeMove'

type ItemTypeEditor = { itemType: ItemType | null; key: string; defaultCategory: string; keywords: string; contextSensitive: boolean; contextCategories: string[]; note: string }

function emptyEditor(defaultCategory = ''): ItemTypeEditor { return { itemType: null, key: '', defaultCategory, keywords: '', contextSensitive: false, contextCategories: [], note: '' } }
function errorMessage(value: unknown, fallback: string) { return value instanceof Error ? value.message : fallback }
function categoryDropId(name: string) { return `category:${name}` }
function keywordPreview(keywords: string[]) { const preview = keywords.slice(0, 3).join('、'); return keywords.length > 3 ? `${preview} 等${keywords.length}个` : preview || '暂无关键词' }

function ItemTypeCard({ itemType, moving, onEdit, onDelete }: { itemType: ItemType; moving: boolean; onEdit: (itemType: ItemType) => void; onDelete: (itemType: ItemType) => void }) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({ id: `item-type:${itemType.key}`, data: { itemTypeKey: itemType.key }, disabled: moving })
  return <article ref={setNodeRef} aria-busy={moving || undefined} className={isDragging ? 'item-type-card item-type-card--dragging' : moving ? 'item-type-card item-type-card--moving' : 'item-type-card'}><div className="item-type-card__handle" {...attributes} {...listeners} aria-label={moving ? `开票项目 ${itemType.key} 正在保存移动` : `拖动开票项目 ${itemType.key} 以调整默认分类`}><strong>{itemType.key}</strong><span>{moving ? '正在保存移动…' : keywordPreview(itemType.keywords)}</span></div><div className="item-type-card__actions"><TextAction icon={<Pencil size={13} />} onPointerDown={(event) => event.stopPropagation()} onClick={() => onEdit(itemType)}>编辑</TextAction><TextAction danger icon={<Trash2 size={13} />} onPointerDown={(event) => event.stopPropagation()} onClick={() => onDelete(itemType)}>删除</TextAction></div></article>
}

function CategoryColumn({ category, itemTypes, movingKeys, onCreate, onEdit, onDelete }: { category: RuleCategory; itemTypes: ItemType[]; movingKeys: Set<string>; onCreate: (categoryName: string) => void; onEdit: (itemType: ItemType) => void; onDelete: (itemType: ItemType) => void }) {
  const { setNodeRef, isOver } = useDroppable({ id: categoryDropId(category.name), data: { categoryName: category.name } })
  return <section ref={setNodeRef} className={isOver ? 'item-type-column item-type-column--over' : 'item-type-column'} aria-label={`${category.name} 默认分类`}><header><strong>{category.name}</strong><TextAction icon={<Plus size={14} />} onClick={() => onCreate(category.name)}>新建</TextAction></header><div className="item-type-column__cards">{itemTypes.map((itemType) => <ItemTypeCard itemType={itemType} key={itemType.key} moving={movingKeys.has(itemType.key)} onEdit={onEdit} onDelete={onDelete} />)}{itemTypes.length === 0 ? <span className="item-type-column__empty">拖到此处设为默认分类</span> : null}</div></section>
}

export function ItemTypeBoard({ categories, itemTypes, onItemTypesChange, onRefresh }: { categories: RuleCategory[]; itemTypes: ItemType[]; onItemTypesChange: (update: SetStateAction<ItemType[]>) => void; onRefresh: () => Promise<void> }) {
  const [editor, setEditor] = useState<ItemTypeEditor | null>(null)
  const [boardError, setBoardError] = useState('')
  const [editorError, setEditorError] = useState('')
  const [saving, setSaving] = useState(false)
  const [movingKeys, setMovingKeys] = useState<Set<string>>(new Set())
  const movingKeyRef = useRef(new Set<string>())
  const { confirm, confirmDialog } = useConfirmDialog()
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }), useSensor(KeyboardSensor))

  function openEditor(itemType?: ItemType, defaultCategory?: string) { setBoardError(''); setEditorError(''); setEditor(itemType ? { itemType, key: itemType.key, defaultCategory: itemType.default_category, keywords: itemType.keywords.join('\n'), contextSensitive: itemType.context_sensitive, contextCategories: itemType.context_categories ?? [], note: itemType.note ?? '' } : emptyEditor(defaultCategory ?? categories[0]?.name ?? '')) }
  async function saveEditor() {
    if (!editor) return
    if (editor.contextSensitive && editor.contextCategories.length === 0) { setEditorError('请至少选择一个业务用途对应分类。'); return }
    setSaving(true); setEditorError('')
    try { await saveItemType({ key: editor.key, ...(editor.itemType ? { original_key: editor.itemType.key, default_category: editor.itemType.default_category } : { default_category: editor.defaultCategory }), keywords: editor.keywords, context_sensitive: editor.contextSensitive, ...(editor.contextSensitive ? { context_categories: editor.contextCategories } : {}), note: editor.note }); setEditor(null); await onRefresh() }
    catch (cause) {
      if (isRuleWritePartialFailure(cause)) { setEditor(null); await onRefresh(); setBoardError(errorMessage(cause, '规则已保存，但自动重算尚未完成')) }
      else setEditorError(errorMessage(cause, '保存开票项目失败'))
    }
    finally { setSaving(false) }
  }
  async function removeItemType(itemType: ItemType) {
    if (!(await confirm({ title: '删除开票项目', message: `确定删除“${itemType.key}”吗？删除后它将不再参与自动分类。`, confirmLabel: '删除' }))) return
    try { await deleteItemType(itemType.key); await onRefresh() }
    catch (cause) {
      if (isRuleWritePartialFailure(cause)) { await onRefresh(); setBoardError('开票项目已删除并自动备份；待处理项目自动重算尚未完成，请稍后重试。') }
      else setBoardError(errorMessage(cause, '删除开票项目失败'))
    }
  }
  function onDragEnd(event: DragEndEvent) {
    const key = event.active.data.current?.itemTypeKey
    const defaultCategory = event.over?.data.current?.categoryName
    const itemType = typeof key === 'string' ? itemTypes.find((item) => item.key === key) : undefined
    if (!itemType || typeof defaultCategory !== 'string' || itemType.default_category === defaultCategory || movingKeyRef.current.has(itemType.key)) return
    movingKeyRef.current.add(itemType.key); setMovingKeys(new Set(movingKeyRef.current))
    void persistItemTypeMove({ key: itemType.key, previousDefaultCategory: itemType.default_category, defaultCategory, onChange: onItemTypesChange, onError: setBoardError, onSuccess: onRefresh }).finally(() => { movingKeyRef.current.delete(itemType.key); setMovingKeys(new Set(movingKeyRef.current)) })
  }

  return <><p className="item-type-board__hint">将开票项目卡片拖到目标分类即可调整默认归属；聚焦卡片后按空格键，再用方向键移动。</p>{boardError ? <ErrorState message={boardError} action={<Button onClick={() => setBoardError('')}>关闭</Button>} /> : null}{categories.length === 0 ? <EmptyState message="请先创建至少一个分类，再维护开票项目。" /> : <DndContext accessibility={{ screenReaderInstructions: { draggable: '按空格键拾取开票项目，再用方向键选择目标分类，按空格键放下。' } }} collisionDetection={closestCenter} sensors={sensors} onDragEnd={onDragEnd}><div className="item-type-board">{categories.map((category) => <CategoryColumn category={category} itemTypes={itemTypes.filter((itemType) => itemType.default_category === category.name)} key={category.name} movingKeys={movingKeys} onCreate={(categoryName) => openEditor(undefined, categoryName)} onEdit={openEditor} onDelete={(itemType) => void removeItemType(itemType)} />)}</div></DndContext>}<Modal className="item-type-editor-modal" open={Boolean(editor)} title={editor?.itemType ? `编辑开票项目：${editor.itemType.key}` : '新建开票项目'} onClose={() => setEditor(null)}>{editor ? <>{editorError ? <ErrorState message={editorError} /> : null}<FormGrid variant="default"><Field label="项目名称" readOnly={Boolean(editor.itemType && !editor.itemType.is_custom)} value={editor.key} onChange={(value) => setEditor({ ...editor, key: value })} /><TextAreaField label="关键词" placeholder="每行一个；也支持 ，、 分隔" rows={7} value={editor.keywords} onChange={(value) => setEditor({ ...editor, keywords: value })} />{!editor.itemType ? <SelectField ariaLabel="默认分类" label="默认分类" options={categories.map((category) => ({ value: category.name, label: category.name }))} sortOptions={false} value={editor.defaultCategory} onChange={(value) => setEditor({ ...editor, defaultCategory: value })} /> : null}<Checkbox ariaLabel="根据业务用途调整分类" checked={editor.contextSensitive} className="item-type-checkbox" onCheckedChange={(contextSensitive) => setEditor({ ...editor, contextSensitive })}>根据业务用途调整分类</Checkbox>{editor.contextSensitive ? <fieldset className="item-type-context-categories"><legend>业务用途对应分类</legend><div>{categories.map((category) => <Checkbox ariaLabel={category.name} checked={editor.contextCategories.includes(category.name)} key={category.name} onCheckedChange={(checked) => setEditor({ ...editor, contextCategories: checked ? [...editor.contextCategories, category.name] : editor.contextCategories.filter((name) => name !== category.name) })}>{category.name}</Checkbox>)}</div></fieldset> : null}<Field label="备注" value={editor.note} onChange={(value) => setEditor({ ...editor, note: value })} /></FormGrid><ModalActions align="end"><Button disabled={saving} icon={<Save size={15} />} variant="primary" onClick={() => void saveEditor()}>保存开票项目</Button><Button onClick={() => setEditor(null)}>取消</Button></ModalActions></> : null}</Modal>{confirmDialog}</>
}

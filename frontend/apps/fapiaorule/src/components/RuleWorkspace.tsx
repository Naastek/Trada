import { ChevronRight, GripVertical, Pencil, Plus, RotateCcw, Save, Search, Trash2 } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { Button, TextAction } from '@trada/ui/controls'
import { useConfirmDialog } from '@trada/ui/surfaces'
import { EmptyState, ErrorState } from '@trada/ui/states'
import { deleteItemType, resetItemTypeOverride, saveItemType, type ItemType, type RuleCategory } from '../api/client'

type Draft = {
  originalKey: string | null
  key: string
  defaultCategory: string
  keywords: string
  contextSensitive: boolean
  note: string
}
type PendingSelection = { key: string; category: string; sourceItems: ItemType[] }
export type RuleFocusRequest = { categoryName: string; nonce: number }

function draftFor(item: ItemType): Draft {
  return { originalKey: item.key, key: item.key, defaultCategory: item.default_category, keywords: item.keywords.join('\n'), contextSensitive: item.context_sensitive, note: item.note ?? '' }
}

function emptyDraft(defaultCategory: string): Draft {
  return { originalKey: null, key: '', defaultCategory, keywords: '', contextSensitive: false, note: '' }
}

function errorMessage(value: unknown, fallback: string) {
  return value instanceof Error ? value.message : fallback
}

function sameDraft(left: Draft | null, right: Draft | null) {
  return Boolean(left && right)
    && left?.originalKey === right?.originalKey
    && left?.key === right?.key
    && left?.defaultCategory === right?.defaultCategory
    && left?.keywords === right?.keywords
    && left?.contextSensitive === right?.contextSensitive
    && left?.note === right?.note
}

export function RuleWorkspace({ categories, itemTypes, onRefresh, onEditCategory, onDeleteCategory, onResetCategory, onDirtyChange, discardRequest = 0, focusRequest = null }: {
  categories: RuleCategory[]
  itemTypes: ItemType[]
  onRefresh: () => Promise<void>
  onEditCategory: (category: RuleCategory) => void
  onDeleteCategory: (category: RuleCategory) => void
  onResetCategory: (category: RuleCategory) => void
  onDirtyChange?: (dirty: boolean) => void
  discardRequest?: number
  focusRequest?: RuleFocusRequest | null
}) {
  const initialCategoryName = categories[0]?.name ?? ''
  const initialItem = itemTypes.find((item) => item.default_category === initialCategoryName) ?? null
  const [query, setQuery] = useState('')
  const [selectedCategoryName, setSelectedCategoryName] = useState(initialCategoryName)
  const [selectedKey, setSelectedKey] = useState<string | null>(initialItem?.key ?? null)
  const [draft, setDraft] = useState<Draft | null>(initialItem ? draftFor(initialItem) : null)
  const [baselineDraft, setBaselineDraft] = useState<Draft | null>(initialItem ? draftFor(initialItem) : null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [saveMessage, setSaveMessage] = useState('')
  const [pendingSelection, setPendingSelection] = useState<PendingSelection | null>(null)
  const { confirm, confirmDialog } = useConfirmDialog()
  const selectedCategory = categories.find((category) => category.name === selectedCategoryName) ?? categories[0] ?? null
  const filteredCategories = useMemo(() => categories.filter((category) => category.name.toLowerCase().includes(query.trim().toLowerCase())), [categories, query])
  const categoryItems = useMemo(() => itemTypes.filter((item) => item.default_category === selectedCategory?.name), [itemTypes, selectedCategory?.name])
  const exactSelectedItem = itemTypes.find((item) => item.key === selectedKey) ?? null
  const selectedItem = draft?.originalKey === null ? null : exactSelectedItem
  const dirty = Boolean(draft && baselineDraft && !sameDraft(draft, baselineDraft))

  function openDraft(nextDraft: Draft | null) {
    setDraft(nextDraft)
    setBaselineDraft(nextDraft)
    setSaveMessage('')
  }

  function confirmDiscardChanges() {
    return confirm({
      title: '放弃未保存的规则修改？',
      message: '当前规则还有未保存的修改，继续后这些内容会丢失。',
      confirmLabel: '放弃并继续',
    })
  }

  function discardChangesBefore(action: () => void) {
    if (!dirty) {
      action()
      return
    }
    void confirmDiscardChanges().then((confirmed) => {
      if (confirmed) action()
    })
  }

  useEffect(() => {
    if (!selectedCategory && categories[0]) setSelectedCategoryName(categories[0].name)
  }, [categories, selectedCategory])
  useEffect(() => {
    onDirtyChange?.(dirty)
  }, [dirty, onDirtyChange])
  useEffect(() => {
    if (!discardRequest || !dirty) return
    setDraft(baselineDraft)
    setSaveMessage('')
  // A monotonically increasing request intentionally discards the current draft.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [discardRequest])
  useEffect(() => {
    if (pendingSelection) {
      if (itemTypes === pendingSelection.sourceItems) return
      const savedItem = itemTypes.find((item) => item.key === pendingSelection.key && item.default_category === pendingSelection.category)
      if (!savedItem) return
      setPendingSelection(null)
      setSelectedKey(savedItem.key)
      openDraft(draftFor(savedItem))
      setSaveMessage('已保存')
      return
    }
    if (!selectedItem) {
      if (selectedKey !== null) { setSelectedKey(null); openDraft(null) }
      return
    }
    if (draft?.originalKey === selectedItem.key) return
    setSelectedKey(selectedItem?.key ?? null)
    openDraft(selectedItem ? draftFor(selectedItem) : null)
  }, [draft?.originalKey, itemTypes, pendingSelection, selectedItem, selectedKey])

  useEffect(() => {
    if (!focusRequest || !categories.some((category) => category.name === focusRequest.categoryName)) return
    void discardChangesBefore(() => {
      const nextItem = itemTypes.find((item) => item.default_category === focusRequest.categoryName) ?? null
      setPendingSelection(null)
      setSelectedCategoryName(focusRequest.categoryName)
      setSelectedKey(nextItem?.key ?? null)
      openDraft(nextItem ? draftFor(nextItem) : null)
      setError('')
    })
  // A nonce intentionally represents a new navigation request.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusRequest?.nonce])

  function selectCategory(name: string) {
    discardChangesBefore(() => {
      const nextItem = itemTypes.find((item) => item.default_category === name) ?? null
      setPendingSelection(null)
      setSelectedCategoryName(name)
      setSelectedKey(nextItem?.key ?? null)
      openDraft(nextItem ? draftFor(nextItem) : null)
      setError('')
    })
  }

  function selectItem(item: ItemType) {
    discardChangesBefore(() => {
      setPendingSelection(null)
      setSelectedKey(item.key)
      openDraft(draftFor(item))
      setError('')
    })
  }

  function createItem() {
    if (!selectedCategory) return
    discardChangesBefore(() => {
      setPendingSelection(null)
      setSelectedKey(null)
      openDraft(emptyDraft(selectedCategory.name))
      setError('')
    })
  }

  async function save() {
    if (!draft || !dirty) return
    if (!draft.key.trim()) { setError('请填写开票项目名称。'); return }
    if (!draft.defaultCategory) { setError('请选择默认报销类目。'); return }
    setSaving(true); setError('')
    setSaveMessage('')
    try {
      await saveItemType({
        key: draft.key,
        ...(draft.originalKey ? { original_key: draft.originalKey } : {}),
        default_category: draft.defaultCategory,
        keywords: draft.keywords,
        context_sensitive: draft.contextSensitive,
        ...(draft.contextSensitive ? { context_categories: [draft.defaultCategory] } : {}),
        note: draft.note,
      })
      setBaselineDraft(draft)
      setSaveMessage('已保存')
      setPendingSelection({ key: draft.key, category: draft.defaultCategory, sourceItems: itemTypes })
      setSelectedCategoryName(draft.defaultCategory)
      setSelectedKey(draft.key)
      await onRefresh()
    } catch (cause) { setError(errorMessage(cause, '保存开票项目失败')) }
    finally { setSaving(false) }
  }

  async function remove(item: ItemType) {
    if (dirty && !(await confirmDiscardChanges())) return
    if (!(await confirm({
      title: '删除开票项目',
      message: item.is_custom ? `确定删除“${item.key}”吗？此操作不可恢复。` : `确定删除制度规则“${item.key}”吗？删除后它将不再参与自动分类。`,
      confirmLabel: '删除',
    }))) return
    setError('')
    try { await deleteItemType(item.key); setPendingSelection(null); setSelectedKey(null); openDraft(null); await onRefresh() }
    catch (cause) { setError(errorMessage(cause, '删除开票项目失败')) }
  }

  async function reset(item: ItemType) {
    if (dirty && !(await confirmDiscardChanges())) return
    setError('')
    setPendingSelection({ key: item.key, category: item.default_category, sourceItems: itemTypes })
    setSelectedKey(item.key)
    openDraft(null)
    try { await resetItemTypeOverride(item.key); await onRefresh() }
    catch (cause) { setError(errorMessage(cause, '恢复开票项目失败')) }
  }

  return <><div className="rule-workspace">
    <aside className="rule-categories" aria-label="报销类目">
      <header><div><h2>分类文件夹</h2><span>{categories.length}</span></div></header>
      <label className="rule-search"><Search aria-hidden="true" size={15} /><input aria-label="搜索报销类目" placeholder="搜索类目" value={query} onChange={(event) => setQuery(event.target.value)} /></label>
      <div className="rule-category-list">{filteredCategories.map((category) => <button aria-label={category.name} className={category.name === selectedCategory?.name ? 'rule-category rule-category--active' : 'rule-category'} key={category.name} type="button" onClick={() => void selectCategory(category.name)}><span><strong title={category.name}>{category.name}</strong><small>{category.is_custom ? '自定义规则' : category.overridden ? '制度规则 · 已调整' : '制度规则'}</small></span><b>{itemTypes.filter((item) => item.default_category === category.name).length}</b><ChevronRight aria-hidden="true" size={15} /></button>)}</div>
    </aside>

    <section className="rule-canvas">
      <header><div><p>默认归类规则</p><h2 title={selectedCategory?.name}>{selectedCategory?.name ?? '请选择类目'}</h2><span>{selectedCategory?.is_custom ? '文件夹名称会参与自动匹配，也可继续添加开票条目和关键词。' : '系统会把命中关键词的发票自动归入本类目。'}</span></div><div className="row-actions">{selectedCategory ? <TextAction icon={<Pencil size={14} />} onClick={() => onEditCategory(selectedCategory)}>编辑类目</TextAction> : null}{selectedCategory && !selectedCategory.is_custom && selectedCategory.overridden ? <TextAction aria-label="恢复制度默认" icon={<RotateCcw size={14} />} onClick={() => onResetCategory(selectedCategory)}>恢复制度默认</TextAction> : null}{selectedCategory?.is_custom ? <TextAction danger icon={<Trash2 size={14} />} onClick={() => onDeleteCategory(selectedCategory)}>删除类目</TextAction> : null}</div></header>
      <div className="rule-flow-label"><span>当发票包含以下开票条目或关键词</span><ChevronRight aria-hidden="true" size={15} /><strong>自动归入「{selectedCategory?.name ?? '-'}」</strong></div>
      {error ? <ErrorState message={error} action={<Button onClick={() => setError('')}>关闭</Button>} /> : null}
      <div className="rule-item-grid">{categoryItems.map((item) => <article className={item.key === selectedItem?.key && draft?.originalKey ? 'rule-item-card rule-item-card--active' : 'rule-item-card'} key={item.key}><button aria-label={`查看开票条目 ${item.key}`} type="button" onClick={() => void selectItem(item)}><GripVertical aria-hidden="true" size={15} /><span><strong title={item.key}>{item.key}</strong><small title={item.keywords.join('、')}>{item.keywords.slice(0, 4).join('、') || '尚未配置关键词'}</small></span><em>{item.is_custom ? '自定义' : item.overridden ? '已调整' : '制度'}</em></button></article>)}{categoryItems.length === 0 ? <EmptyState message="本类目还没有开票条目，可直接新建。" /> : null}<button aria-label="新建开票条目" className="rule-item-create" type="button" onClick={() => void createItem()}><Plus aria-hidden="true" size={18} /><span>新建开票条目</span><small>补充项目名称和识别关键词</small></button></div>
    </section>

    <aside className="rule-inspector" aria-label="规则详情">
      <header><p>规则详情</p><h2>{draft?.originalKey ? '编辑开票条目' : draft ? '新建开票条目' : '选择一个条目'}</h2></header>
      {!draft ? <EmptyState message="从中间选择一个开票条目查看规则。" /> : <div className="rule-inspector__form">
        <label><span>开票项目名称 *</span><input readOnly={Boolean(draft.originalKey && !selectedItem?.is_custom)} value={draft.key} onChange={(event) => { setDraft({ ...draft, key: event.target.value }); setSaveMessage('') }} /></label>
        <label><span>默认报销类目 *</span><select value={draft.defaultCategory} onChange={(event) => { setDraft({ ...draft, defaultCategory: event.target.value }); setSaveMessage('') }}>{categories.map((category) => <option key={category.name} value={category.name}>{category.name}</option>)}</select></label>
        <label><span>识别关键词</span><textarea rows={8} placeholder="每行一个关键词" value={draft.keywords} onChange={(event) => { setDraft({ ...draft, keywords: event.target.value }); setSaveMessage('') }} /><small>支持换行、逗号或顿号分隔</small></label>
        <label className="rule-toggle"><input checked={draft.contextSensitive} type="checkbox" onChange={(event) => { setDraft({ ...draft, contextSensitive: event.target.checked }); setSaveMessage('') }} /><span><strong>根据业务用途调整分类</strong><small>例如同一张住宿发票，可根据“出差”或“客户接待”等用途调整归属</small></span></label>
        <label><span>备注</span><textarea rows={3} value={draft.note} onChange={(event) => { setDraft({ ...draft, note: event.target.value }); setSaveMessage('') }} /></label>
        <div className="rule-inspector__actions"><Button disabled={saving || !dirty} icon={<Save size={14} />} variant="primary" onClick={() => void save()}>{saving ? '正在保存…' : '保存开票项目'}</Button>{selectedItem && draft.originalKey ? <Button aria-label="删除开票项目" icon={<Trash2 size={14} />} variant="danger" onClick={() => void remove(selectedItem)}>删除</Button> : null}{selectedItem && !selectedItem.is_custom && selectedItem.overridden ? <Button icon={<RotateCcw size={14} />} onClick={() => void reset(selectedItem)}>恢复默认</Button> : null}<span className={dirty ? 'rule-save-state rule-save-state--dirty' : 'rule-save-state'} role="status">{dirty ? '有未保存修改' : saveMessage || '没有待保存修改'}</span></div>
      </div>}
    </aside>
  </div>{confirmDialog}</>
}

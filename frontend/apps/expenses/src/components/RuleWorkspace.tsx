import { ChevronRight, GripVertical, Pencil, Plus, Save, Search, Trash2 } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { Button, TextAction } from '@trada/ui/controls'
import { CheckboxField, SelectField } from '@trada/ui/form'
import { HelpTip, useConfirmDialog } from '@trada/ui/surfaces'
import { DynamicSummary, type DynamicSummaryItem } from '@trada/ui/dynamicSummary'
import { EmptyState, ErrorState } from '@trada/ui/states'
import { deleteItemType, isRuleWritePartialFailure, saveItemType, type ItemType, type RuleCategory } from '../api/client'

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

export function RuleWorkspace({ categories, itemTypes, onRefresh, onEditCategory, onDeleteCategory, onDirtyChange, discardRequest = 0, focusRequest = null }: {
  categories: RuleCategory[]
  itemTypes: ItemType[]
  onRefresh: () => Promise<void>
  onEditCategory: (category: RuleCategory) => void
  onDeleteCategory: (category: RuleCategory) => void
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
  const summaryItems: DynamicSummaryItem[] = [
    { id: 'categories', label: '分类文件夹', value: `${categories.length} 个`, state: 'ready', active: categories.length > 0, priority: 1 },
    { id: 'item-types', label: '开票项目', value: `${itemTypes.length} 项`, state: 'ready', active: itemTypes.length > 0, priority: 2 },
    { id: 'custom-categories', label: '自定义分类', value: `${categories.filter((category) => category.is_custom).length} 个`, state: 'ready', active: categories.some((category) => category.is_custom), priority: 3 },
    { id: 'context-sensitive', label: '按用途调整', value: `${itemTypes.filter((item) => item.context_sensitive).length} 项`, state: 'ready', active: itemTypes.some((item) => item.context_sensitive), priority: 4 },
    { id: 'draft-status', label: '当前编辑', value: dirty ? '有待保存修改' : '已保存', severity: dirty ? 'attention' : 'normal', state: 'ready', active: dirty, priority: 5 },
  ]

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
    } catch (cause) {
      if (isRuleWritePartialFailure(cause)) {
        setBaselineDraft(draft)
        setPendingSelection({ key: draft.key, category: draft.defaultCategory, sourceItems: itemTypes })
        setSelectedCategoryName(draft.defaultCategory)
        setSelectedKey(draft.key)
        await onRefresh()
      }
      setError(errorMessage(cause, '保存开票项目失败'))
    }
    finally { setSaving(false) }
  }

  async function remove(item: ItemType) {
    if (dirty && !(await confirmDiscardChanges())) return
    if (!(await confirm({
      title: '删除开票项目',
      message: `确定删除“${item.key}”吗？删除后它将不再参与自动分类。`,
      confirmLabel: '删除',
    }))) return
    setError('')
    try { await deleteItemType(item.key); setPendingSelection(null); setSelectedKey(null); openDraft(null); await onRefresh() }
    catch (cause) {
      if (isRuleWritePartialFailure(cause)) {
        setPendingSelection(null); setSelectedKey(null); openDraft(null); await onRefresh()
        setError('开票项目已删除并自动备份；待处理项目自动重算尚未完成，请稍后重试。')
      } else setError(errorMessage(cause, '删除开票项目失败'))
    }
  }

  return <><DynamicSummary defaultVisibleCount={5} items={summaryItems} preferenceKey="rules" scopeLabel="当前有效规则" title="规则摘要" /><div className="rule-workspace">
    <aside className="rule-categories" aria-label="报销类目">
      <header><div><h2>分类文件夹</h2><span>{categories.length}</span></div></header>
      <label className="rule-search"><Search aria-hidden="true" size={15} /><input aria-label="搜索报销类目" placeholder="搜索类目" value={query} onChange={(event) => setQuery(event.target.value)} /></label>
      <div className="rule-category-list">{filteredCategories.map((category) => <button aria-label={category.name} className={category.name === selectedCategory?.name ? 'rule-category rule-category--active' : 'rule-category'} key={category.name} type="button" onClick={() => void selectCategory(category.name)}><span><strong title={category.name}>{category.name}</strong></span><b>{itemTypes.filter((item) => item.default_category === category.name).length}</b><ChevronRight aria-hidden="true" size={15} /></button>)}</div>
    </aside>

    <section className="rule-canvas">
      <header><div><h2 title={selectedCategory?.name}>{selectedCategory?.name ?? '请选择类目'}</h2><HelpTip content="按已保存的开票项目和关键词自动归类。" label="分类规则说明" /></div><div className="row-actions">{selectedCategory ? <TextAction icon={<Pencil size={14} />} onClick={() => onEditCategory(selectedCategory)}>编辑类目</TextAction> : null}{selectedCategory?.is_custom ? <TextAction danger icon={<Trash2 size={14} />} onClick={() => onDeleteCategory(selectedCategory)}>删除类目</TextAction> : null}</div></header>
      <div className="rule-flow-label"><span>当发票包含以下开票项目或关键词</span><ChevronRight aria-hidden="true" size={15} /><strong>自动归入「{selectedCategory?.name ?? '-'}」</strong></div>
      {error ? <ErrorState message={error} action={<Button onClick={() => setError('')}>关闭</Button>} /> : null}
      <div className="rule-item-grid">{categoryItems.map((item) => <article className={item.key === selectedItem?.key && draft?.originalKey ? 'rule-item-card rule-item-card--active' : 'rule-item-card'} key={item.key}><button aria-label={`查看开票项目 ${item.key}`} type="button" onClick={() => void selectItem(item)}><GripVertical aria-hidden="true" size={15} /><span><strong title={item.key}>{item.key}</strong><small title={item.keywords.join('、')}>{item.keywords.slice(0, 4).join('、') || '尚未配置关键词'}</small></span></button></article>)}{categoryItems.length === 0 ? <EmptyState message="本类目还没有开票项目，可直接新建。" /> : null}<button aria-label="新建开票项目" className="rule-item-create" type="button" onClick={() => void createItem()}><Plus aria-hidden="true" size={18} /><span>新建开票项目</span><small>补充项目名称和识别关键词</small></button></div>
    </section>

    <aside className="rule-inspector" aria-label="规则详情">
      <header><p>规则详情</p><h2>{draft?.originalKey ? '编辑开票项目' : draft ? '新建开票项目' : '选择一个条目'}</h2></header>
      {!draft ? <EmptyState message="从中间选择一个开票项目查看规则。" /> : <div className="rule-inspector__form">
        <label><span>开票项目名称 *</span><input readOnly={Boolean(draft.originalKey && !selectedItem?.is_custom)} value={draft.key} onChange={(event) => { setDraft({ ...draft, key: event.target.value }); setSaveMessage('') }} /></label>
        <SelectField ariaLabel="默认报销类目" required label="默认报销类目" options={categories.map((category) => ({ value: category.name, label: category.name }))} sortOptions={false} value={draft.defaultCategory} onChange={(defaultCategory) => { setDraft({ ...draft, defaultCategory }); setSaveMessage('') }} />
        <label><span>识别关键词</span><textarea rows={8} placeholder="每行一个关键词" value={draft.keywords} onChange={(event) => { setDraft({ ...draft, keywords: event.target.value }); setSaveMessage('') }} /><small>支持换行、逗号或顿号分隔</small></label>
        <CheckboxField
          checked={draft.contextSensitive}
          className="rule-toggle"
          description="例如同一张住宿发票，可根据“出差”或“客户接待”等用途调整归属"
          label={<strong>根据业务用途调整分类</strong>}
          onCheckedChange={(contextSensitive) => { setDraft({ ...draft, contextSensitive }); setSaveMessage('') }}
        />
        <label><span>备注</span><textarea rows={3} value={draft.note} onChange={(event) => { setDraft({ ...draft, note: event.target.value }); setSaveMessage('') }} /></label>
        <div className="rule-inspector__actions"><Button disabled={saving || !dirty} icon={<Save size={14} />} variant="primary" onClick={() => void save()}>{saving ? '正在保存…' : '保存开票项目'}</Button>{selectedItem && draft.originalKey ? <Button aria-label="删除开票项目" icon={<Trash2 size={14} />} variant="danger" onClick={() => void remove(selectedItem)}>删除</Button> : null}{dirty || saveMessage ? <span className={dirty ? 'rule-save-state rule-save-state--dirty' : 'rule-save-state'} role="status">{dirty ? '有未保存修改' : saveMessage}</span> : null}</div>
      </div>}
    </aside>
  </div>{confirmDialog}</>
}

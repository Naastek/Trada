import { requestErrorMessage } from '../errorMessage'
import { Pencil, Plus, Save, Trash2 } from 'lucide-react'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { replaceSearchParams } from '@trada/shared/navigationState'
import { Button } from '@trada/ui/controls'
import { CheckboxField, Field, FormActions, SearchField, SelectField, TextAreaField } from '@trada/ui/form'
import { DynamicSummary, type DynamicSummaryItem } from '@trada/ui/dynamicSummary'
import { EmptyState, ErrorState } from '@trada/ui/states'
import { Page, Panel, useConfirmDialog } from '@trada/ui/surfaces'
import { PageActions } from '@trada/ui/layout'
import { WorkspaceTabsPage } from '@trada/ui/workspaceTabs'
import { deleteItemType, isRuleWritePartialFailure, saveItemType, type ItemType, type RuleCategory } from '../api/client'

type Draft = { originalKey: string | null; key: string; defaultCategory: string; keywords: string; contextSensitive: boolean; note: string }
type PendingSelection = { key: string; category: string; sourceItems: ItemType[] }
export type RuleFocusRequest = { categoryName: string; nonce: number }

function draftFor(item: ItemType): Draft {
  return { originalKey: item.key, key: item.key, defaultCategory: item.default_category, keywords: item.keywords.join('\n'), contextSensitive: item.context_sensitive, note: item.note ?? '' }
}

function emptyDraft(defaultCategory: string): Draft { return { originalKey: null, key: '', defaultCategory, keywords: '', contextSensitive: false, note: '' } }
function errorMessage(value: unknown, fallback: string) { return requestErrorMessage(value, fallback) }
function sameDraft(left: Draft | null, right: Draft | null) {
  return Boolean(left && right) && left?.originalKey === right?.originalKey && left?.key === right?.key && left?.defaultCategory === right?.defaultCategory && left?.keywords === right?.keywords && left?.contextSensitive === right?.contextSensitive && left?.note === right?.note
}
function initialRuleSearchParam(key: string) { return new URLSearchParams(window.location.search).get(key) ?? '' }

export function RuleWorkspace({ categories, itemTypes, onRefresh, onEditCategory, onDeleteCategory, onDirtyChange, discardRequest = 0, focusRequest = null, actions }: {
  categories: RuleCategory[]
  itemTypes: ItemType[]
  onRefresh: () => Promise<void>
  onEditCategory: (category: RuleCategory) => void
  onDeleteCategory: (category: RuleCategory) => void
  onDirtyChange?: (dirty: boolean) => void
  discardRequest?: number
  focusRequest?: RuleFocusRequest | null
  actions?: ReactNode
}) {
  const initialCategoryName = initialRuleSearchParam('ruleCategory') || categories[0]?.name || ''
  const initialItem = itemTypes.find((item) => item.key === initialRuleSearchParam('ruleItem') && item.default_category === initialCategoryName)
    ?? itemTypes.find((item) => item.default_category === initialCategoryName)
    ?? null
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
  const categoryItems = useMemo(() => itemTypes.filter((item) => item.default_category === selectedCategory?.name), [itemTypes, selectedCategory?.name])
  const filteredItems = useMemo(() => {
    const normalized = query.trim().toLowerCase()
    return normalized ? categoryItems.filter((item) => [item.key, ...item.keywords].some((value) => value.toLowerCase().includes(normalized))) : categoryItems
  }, [categoryItems, query])
  const selectedItem = draft?.originalKey === null ? null : categoryItems.find((item) => item.key === selectedKey) ?? null
  const dirty = Boolean(draft && baselineDraft && !sameDraft(draft, baselineDraft))
  const summaryItems: DynamicSummaryItem[] = [
    { id: 'categories', label: '报销类目', value: `${categories.length} 个`, state: 'ready', active: categories.length > 0, priority: 1 },
    { id: 'item-types', label: '开票项目', value: `${itemTypes.length} 项`, state: 'ready', active: itemTypes.length > 0, priority: 2 },
    { id: 'custom-categories', label: '自定义类目', value: `${categories.filter((category) => category.is_custom).length} 个`, state: 'ready', active: categories.some((category) => category.is_custom), priority: 3 },
    { id: 'context-sensitive', label: '按用途调整', value: `${itemTypes.filter((item) => item.context_sensitive).length} 项`, state: 'ready', active: itemTypes.some((item) => item.context_sensitive), priority: 4 },
    { id: 'draft-status', label: '当前编辑', value: dirty ? '有待保存修改' : '已保存', severity: dirty ? 'attention' : 'normal', state: 'ready', active: dirty, priority: 5 },
  ]

  function writeRuleFocus(categoryName: string, itemKey: string | null) { replaceSearchParams({ ruleCategory: categoryName || null, ruleItem: itemKey }) }
  function openDraft(nextDraft: Draft | null) { setDraft(nextDraft); setBaselineDraft(nextDraft); setSaveMessage('') }
  function confirmDiscardChanges() { return confirm({ title: '放弃未保存的规则修改？', message: '当前规则还有未保存的修改，继续后这些内容会丢失。', confirmLabel: '放弃并继续' }) }
  function discardChangesBefore(action: () => void) {
    if (!dirty) { action(); return }
    void confirmDiscardChanges().then((confirmed) => { if (confirmed) action() })
  }

  useEffect(() => {
    if (!selectedCategory || selectedCategoryName === selectedCategory.name) return
    const nextItem = itemTypes.find((item) => item.default_category === selectedCategory.name) ?? null
    setSelectedCategoryName(selectedCategory.name)
    setSelectedKey(nextItem?.key ?? null)
    writeRuleFocus(selectedCategory.name, nextItem?.key ?? null)
    openDraft(nextItem ? draftFor(nextItem) : null)
  }, [itemTypes, selectedCategory, selectedCategoryName])
  useEffect(() => {
    if (!selectedCategory) return
    const params = new URLSearchParams(window.location.search)
    if (params.get('ruleCategory') !== selectedCategory.name || params.get('ruleItem') !== selectedKey) {
      writeRuleFocus(selectedCategory.name, selectedKey)
    }
  }, [selectedCategory, selectedKey])
  useEffect(() => { onDirtyChange?.(dirty) }, [dirty, onDirtyChange])
  useEffect(() => {
    if (!discardRequest || !dirty) return
    setDraft(baselineDraft); setSaveMessage('')
  // A monotonically increasing request intentionally discards the current draft.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [discardRequest])
  useEffect(() => {
    if (pendingSelection) {
      if (itemTypes === pendingSelection.sourceItems) return
      const savedItem = itemTypes.find((item) => item.key === pendingSelection.key && item.default_category === pendingSelection.category)
      if (!savedItem) return
      setPendingSelection(null); setSelectedCategoryName(savedItem.default_category); setSelectedKey(savedItem.key)
      writeRuleFocus(savedItem.default_category, savedItem.key); openDraft(draftFor(savedItem)); setSaveMessage('已保存')
      return
    }
    if (!selectedItem) {
      if (selectedKey !== null && draft?.originalKey !== null) {
        setSelectedKey(null); writeRuleFocus(selectedCategory?.name ?? '', null); openDraft(null)
      }
      return
    }
    if (draft?.originalKey === selectedItem.key) return
    setSelectedKey(selectedItem.key); writeRuleFocus(selectedItem.default_category, selectedItem.key); openDraft(draftFor(selectedItem))
  }, [draft?.originalKey, itemTypes, pendingSelection, selectedCategory?.name, selectedItem, selectedKey])
  useEffect(() => {
    if (!focusRequest || !categories.some((category) => category.name === focusRequest.categoryName)) return
    void discardChangesBefore(() => {
      const nextItem = itemTypes.find((item) => item.default_category === focusRequest.categoryName) ?? null
      setPendingSelection(null); setSelectedCategoryName(focusRequest.categoryName); setSelectedKey(nextItem?.key ?? null)
      writeRuleFocus(focusRequest.categoryName, nextItem?.key ?? null); openDraft(nextItem ? draftFor(nextItem) : null); setError('')
    })
  // A nonce intentionally represents a new navigation request.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusRequest?.nonce])

  function selectCategory(name: string) {
    discardChangesBefore(() => {
      const nextItem = itemTypes.find((item) => item.default_category === name) ?? null
      setPendingSelection(null); setSelectedCategoryName(name); setSelectedKey(nextItem?.key ?? null)
      writeRuleFocus(name, nextItem?.key ?? null); openDraft(nextItem ? draftFor(nextItem) : null); setError('')
    })
  }
  function selectItem(key: string) {
    const item = categoryItems.find((candidate) => candidate.key === key) ?? null
    discardChangesBefore(() => {
      setPendingSelection(null); setSelectedKey(item?.key ?? null)
      writeRuleFocus(selectedCategory?.name ?? '', item?.key ?? null); openDraft(item ? draftFor(item) : null); setError('')
    })
  }
  function createItem() {
    if (!selectedCategory) return
    discardChangesBefore(() => {
      setPendingSelection(null); setSelectedKey(null); writeRuleFocus(selectedCategory.name, null); openDraft(emptyDraft(selectedCategory.name)); setError('')
    })
  }
  async function save() {
    if (!draft || !dirty) return
    if (!draft.key.trim()) { setError('请填写开票项目名称。'); return }
    if (!draft.defaultCategory) { setError('请选择默认报销类目。'); return }
    setSaving(true); setError(''); setSaveMessage('')
    try {
      await saveItemType({ key: draft.key, ...(draft.originalKey ? { original_key: draft.originalKey } : {}), default_category: draft.defaultCategory, keywords: draft.keywords, context_sensitive: draft.contextSensitive, ...(draft.contextSensitive ? { context_categories: [draft.defaultCategory] } : {}), note: draft.note })
      setBaselineDraft(draft); setSaveMessage('已保存'); setPendingSelection({ key: draft.key, category: draft.defaultCategory, sourceItems: itemTypes }); setSelectedCategoryName(draft.defaultCategory); setSelectedKey(draft.key); writeRuleFocus(draft.defaultCategory, draft.key)
      await onRefresh()
    } catch (cause) {
      if (isRuleWritePartialFailure(cause)) {
        setBaselineDraft(draft); setPendingSelection({ key: draft.key, category: draft.defaultCategory, sourceItems: itemTypes }); setSelectedCategoryName(draft.defaultCategory); setSelectedKey(draft.key); writeRuleFocus(draft.defaultCategory, draft.key); await onRefresh()
      }
      setError(errorMessage(cause, '保存开票项目失败'))
    } finally { setSaving(false) }
  }
  async function remove(item: ItemType) {
    if (dirty && !(await confirmDiscardChanges())) return
    if (!(await confirm({ title: '删除开票项目', message: `确定删除“${item.key}”吗？删除后它将不再参与自动分类。`, confirmLabel: '删除' }))) return
    setError('')
    try {
      await deleteItemType(item.key); setPendingSelection(null); setSelectedKey(null); writeRuleFocus(selectedCategory?.name ?? '', null); openDraft(null); await onRefresh()
    } catch (cause) {
      if (isRuleWritePartialFailure(cause)) {
        setPendingSelection(null); setSelectedKey(null); writeRuleFocus(selectedCategory?.name ?? '', null); openDraft(null); await onRefresh(); setError('开票项目已删除并自动备份；待处理项目自动重算尚未完成，请稍后重试。')
      } else setError(errorMessage(cause, '删除开票项目失败'))
    }
  }

  if (!categories.length) return <Page title="规则维护"><EmptyState message="暂时没有可维护的报销类目。" /></Page>

  const tabs = categories.map((category) => ({ value: category.name, label: category.name }))
  const activeTab = selectedCategory?.name ?? ''
  return <WorkspaceTabsPage actions={actions} label="报销类目" options={tabs} title="规则维护" value={activeTab} onChange={selectCategory}>
    <DynamicSummary defaultVisibleCount={5} items={summaryItems} preferenceKey="rules" scopeLabel="当前有效规则" title="规则摘要" />
    <Panel actions={<PageActions>{selectedCategory ? <Button icon={<Pencil size={14} />} onClick={() => onEditCategory(selectedCategory)}>编辑类目</Button> : null}{selectedCategory?.is_custom ? <Button icon={<Trash2 size={14} />} variant="danger-subtle" onClick={() => onDeleteCategory(selectedCategory)}>删除类目</Button> : null}</PageActions>} title={selectedCategory?.name ?? '请选择类目'} titleHint="按已保存的开票项目和关键词自动归类。">
      {error ? <ErrorState message={error} action={<Button onClick={() => setError('')}>关闭</Button>} /> : null}
      <div className="rule-record-selector"><SearchField ariaLabel="搜索开票项目" placeholder="搜索开票项目或关键词" value={query} onValueChange={setQuery} /><SelectField ariaLabel="选择开票项目" emptyLabel="请选择开票项目" label="开票项目" options={filteredItems.map((item) => ({ value: item.key, label: item.key }))} sortOptions={false} value={selectedKey ?? ''} onChange={selectItem} /><Button icon={<Plus size={15} />} variant="primary" onClick={createItem}>新建开票项目</Button></div>
      {!categoryItems.length ? <EmptyState message="本类目还没有开票项目，可直接新建。" /> : null}
      {!draft ? <EmptyState message="从上方选择一个开票项目查看规则。" /> : <div className="rule-inspector__form"><Field label="开票项目名称" readOnly={Boolean(draft.originalKey && !selectedItem?.is_custom)} required value={draft.key} onChange={(key) => { setDraft({ ...draft, key }); setSaveMessage('') }} /><SelectField ariaLabel="默认报销类目" required label="默认报销类目" options={categories.map((category) => ({ value: category.name, label: category.name }))} sortOptions={false} value={draft.defaultCategory} onChange={(defaultCategory) => { setDraft({ ...draft, defaultCategory }); setSaveMessage('') }} /><TextAreaField label={<>识别关键词<small>支持换行、逗号或顿号分隔</small></>} placeholder="每行一个关键词" rows={8} value={draft.keywords} onChange={(keywords) => { setDraft({ ...draft, keywords }); setSaveMessage('') }} /><CheckboxField checked={draft.contextSensitive} className="rule-toggle" description="例如同一张住宿发票，可根据“出差”或“客户接待”等用途调整归属" label={<strong>根据业务用途调整分类</strong>} onCheckedChange={(contextSensitive) => { setDraft({ ...draft, contextSensitive }); setSaveMessage('') }} /><TextAreaField label="备注" rows={3} value={draft.note} onChange={(note) => { setDraft({ ...draft, note }); setSaveMessage('') }} /><FormActions><Button disabled={saving || !dirty} icon={<Save size={14} />} variant="primary" onClick={() => void save()} loading={saving}>{'保存开票项目'}</Button>{selectedItem && draft.originalKey ? <Button aria-label="删除开票项目" icon={<Trash2 size={14} />} variant="danger-subtle" onClick={() => void remove(selectedItem)}>删除</Button> : null}{dirty || saveMessage ? <span className={dirty ? 'rule-save-state rule-save-state--dirty' : 'rule-save-state'} role="status">{dirty ? '有未保存修改' : saveMessage}</span> : null}</FormActions></div>}
    </Panel>
    {confirmDialog}
  </WorkspaceTabsPage>
}

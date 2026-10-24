import { createContext, useContext, useEffect, useId, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { ArrowDown, ArrowUp, ChevronDown, ChevronUp, GripVertical, Pin, SlidersHorizontal } from 'lucide-react'
import { Button, IconButton, TextAction } from './controls'
import { SelectField } from './form'
import { ChoiceSelectControl } from './choiceSelect'
import { SwitchField } from './checkbox'
import { HelpTip, Modal, ModalActions } from './surfaces'
import {
  defaultSummaryPreferences, moveSummaryPreference, orderSummaryItems, parseSummaryPreferences,
  summaryNeedsAttention, summaryPreferenceStorageKey, summaryVisibleItems,
  type SummaryDataState, type SummaryOrderingItem, type SummaryPreferences, type SummarySeverity,
} from './summaryModel'

export type { SummaryDataState, SummaryPreferences, SummarySeverity } from './summaryModel'

export interface DynamicSummaryItem extends SummaryOrderingItem {
  label: string
  value: ReactNode
  unit?: string
  description?: string
  hint?: string
  icon?: ReactNode
  /** Business wording for a non-ready state, e.g. financial evidence pending review. */
  statusLabel?: string
  onClick?: () => void
}

export interface DynamicSummaryProps {
  preferenceKey: string
  items: readonly DynamicSummaryItem[]
  title?: string
  defaultVisibleCount?: number
  scopeLabel?: string
  className?: string
}

const PreferenceIdentity = createContext<{ appId: string; userId: string | null }>({ appId: '', userId: null })
const preferenceChangedEvent = 'trada:summary-preferences-changed'

/** The actor identity is supplied by each authenticated app, never the selected business object. */
export function SummaryPreferencesProvider({ appId, userId, children }: {
  appId: string
  userId: string | null
  children: ReactNode
}) {
  const identity = useMemo(() => ({ appId, userId }), [appId, userId])
  return <PreferenceIdentity.Provider value={identity}>{children}</PreferenceIdentity.Provider>
}

function readPreferences(storageKey: string | null, count: number): SummaryPreferences {
  if (!storageKey || typeof window === 'undefined') return defaultSummaryPreferences(count)
  try {
    const raw = window.localStorage.getItem(storageKey)
    return raw && raw.length <= 100_000 ? parseSummaryPreferences(JSON.parse(raw), count) : defaultSummaryPreferences(count)
  } catch {
    return defaultSummaryPreferences(count)
  }
}

const stateLabels: Record<Exclude<SummaryDataState, 'ready'>, string> = {
  unknown: '待确认', stale: '待更新', error: '读取失败', loading: '读取中', 'not-applicable': '不适用',
}

function normalizeItem(item: DynamicSummaryItem): DynamicSummaryItem {
  const missingValue = item.value === null || item.value === undefined
    || (typeof item.value === 'number' && !Number.isFinite(item.value))
    || (typeof item.value === 'string' && !item.value.trim())
  return missingValue && (!item.state || item.state === 'ready') ? { ...item, state: 'unknown' } : item
}

/** Generic presentation. No data fetch, business ranking inference, or metric persistence. */
export function DynamicSummary(props: DynamicSummaryProps) {
  const { appId, userId } = useContext(PreferenceIdentity)
  const storageKey = summaryPreferenceStorageKey(appId, userId, props.preferenceKey)
  // Account/page changes remount local disclosure and drafts before they can leak across scopes.
  return <DynamicSummarySession key={storageKey ?? `${appId}:${userId ?? ''}:${props.preferenceKey}`} {...props} storageKey={storageKey} />
}

function DynamicSummarySession({
  items, preferenceKey, title = '页面摘要', defaultVisibleCount = 5, scopeLabel, className, storageKey,
}: DynamicSummaryProps & { storageKey: string | null }) {
  const id = useId()
  const [preferences, setPreferences] = useState(() => readPreferences(storageKey, defaultVisibleCount))
  const [expanded, setExpanded] = useState(false)
  const [draft, setDraft] = useState<SummaryPreferences | null>(null)
  const [saveError, setSaveError] = useState('')
  const [savedNotice, setSavedNotice] = useState('')
  const [heldIds, setHeldIds] = useState<string[] | null>(null)
  const pointerInside = useRef(false)
  const rootRef = useRef<HTMLElement>(null)

  useEffect(() => {
    if (!storageKey) return
    const refresh = (event: Event) => {
      const changedKey = event instanceof window.StorageEvent ? event.key : (event as CustomEvent<string>).detail
      if (changedKey !== null && changedKey !== storageKey) return
      setPreferences(readPreferences(storageKey, defaultVisibleCount))
    }
    window.addEventListener('storage', refresh)
    window.addEventListener(preferenceChangedEvent, refresh)
    return () => {
      window.removeEventListener('storage', refresh)
      window.removeEventListener(preferenceChangedEvent, refresh)
    }
  }, [storageKey, defaultVisibleCount])

  const normalized = items.map(normalizeItem)
  const ordered = orderSummaryItems(normalized, preferences)
  const canExpand = summaryVisibleItems(ordered, preferences, false).length < ordered.length
  const proposed = summaryVisibleItems(ordered, preferences, expanded)
  const byId = new Map(ordered.map((item) => [item.id, item]))
  // Freeze identifiers only. Values, evidence and permission-driven removals stay current.
  const visible = heldIds ? heldIds.flatMap((itemId) => byId.has(itemId) ? [byId.get(itemId)!] : []) : proposed
  const visibleIds = new Set(visible.map((item) => item.id))
  const hiddenAttentionCount = ordered.filter((item) => !visibleIds.has(item.id) && summaryNeedsAttention(item)).length
  const holdPosition = () => { if (!heldIds) setHeldIds(visible.map((item) => item.id)) }
  const releasePosition = () => {
    if (!pointerInside.current && !draft && !rootRef.current?.contains(document.activeElement)) setHeldIds(null)
  }

  function openSettings() {
    setDraft({ ...preferences, order: manualOrder(normalized, preferences) })
    setHeldIds(visible.map((item) => item.id))
    setSaveError('')
    setSavedNotice('')
  }

  function savePreferences() {
    if (!draft) return
    const next = parseSummaryPreferences(draft, defaultVisibleCount)
    if (storageKey) {
      try {
        window.localStorage.setItem(storageKey, JSON.stringify(next))
      } catch {
        setSaveError('摘要设置未能保存到本机，请重试。')
        return
      }
    }
    setPreferences(next)
    setDraft(null)
    setHeldIds(null)
    setSavedNotice(storageKey ? '摘要设置已保存' : '摘要设置已应用，仅本次页面有效')
    if (storageKey) window.dispatchEvent(new window.CustomEvent(preferenceChangedEvent, { detail: storageKey }))
  }

  if (!ordered.length) return null

  return (
    <section ref={rootRef} className={['trada-dynamic-summary', className].filter(Boolean).join(' ')} role="group" aria-label={title}
      data-summary-page={preferenceKey}
      onPointerEnter={() => { pointerInside.current = true; holdPosition() }}
      onPointerLeave={() => { pointerInside.current = false; releasePosition() }}
      onFocusCapture={holdPosition}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null) && !pointerInside.current && !draft) setHeldIds(null)
      }}>
      <div className="trada-dynamic-summary__header">
        <div className="trada-dynamic-summary__heading">
          <h2>{title}</h2>
          {scopeLabel ? <span className="trada-dynamic-summary__scope">{scopeLabel}</span> : null}
        </div>
        <div className="trada-dynamic-summary__actions">
          {canExpand ? <TextAction aria-controls={`${id}-items`} aria-expanded={expanded}
            icon={expanded ? <ChevronUp aria-hidden="true" size={14} /> : <ChevronDown aria-hidden="true" size={14} />}
            onClick={() => { setExpanded((value) => !value); setHeldIds(null) }}>
            {expanded ? '收起摘要' : `全部展开（${ordered.length}）`}
          </TextAction> : null}
          <TextAction icon={<SlidersHorizontal aria-hidden="true" size={14} />} onClick={openSettings}>摘要设置</TextAction>
        </div>
      </div>
      <div id={`${id}-items`} className="trada-dynamic-summary__items" style={{ '--summary-visible-count': Math.min(6, Math.max(1, visible.length)) } as CSSProperties}>
        {visible.map((item) => <SummaryMetric key={item.id} item={item} pinned={preferences.pinnedIds.includes(item.id)} />)}
      </div>
      {!visible.length ? <p className="trada-dynamic-summary__notice">摘要已收起，可展开查看全部信息。</p> : null}
      {hiddenAttentionCount > 0 ? <TextAction className="trada-dynamic-summary__attention" onClick={() => { setExpanded(true); setHeldIds(null) }}>
        还有 {hiddenAttentionCount} 项需要关注，展开查看
      </TextAction> : null}
      {savedNotice ? <span className="sr-only" role="status">{savedNotice}</span> : null}
      <Modal title="摘要设置" open={draft !== null} onClose={() => { setDraft(null); setSaveError('') }} className="trada-summary-settings">
        {draft ? <>
          <div className="trada-summary-settings__context">
            <strong>{title}</strong><span>{storageKey ? '仅影响我在本机的此页显示' : '仅本次页面有效'}</span>
          </div>
          <SelectField label="默认展示" value={String(draft.visibleCount)} options={[4, 5, 6].map((count) => ({ value: String(count), label: `${count} 项` }))}
            onChange={(value) => setDraft({ ...draft, visibleCount: Number(value) })} />
          <div className="trada-summary-settings__toggles">
            <SwitchField label="紧急事项自动靠前" checked={draft.urgentFirst} onCheckedChange={(checked) => setDraft({ ...draft, urgentFirst: checked })} />
            <SwitchField label="无告警、无事项的信息后置" checked={draft.inactiveLast} onCheckedChange={(checked) => setDraft({ ...draft, inactiveLast: checked })} />
          </div>
          <div className="trada-summary-settings__section-title"><h3>我的优先顺序</h3>
            <HelpTip label="摘要排序说明" content="开启自动排序后，先按紧急程度和发生时间排列，同级再使用你的优先顺序。紧急事项与待确认信息会优先于常规置顶，并可从展开区域查看。拖动或使用上下移动按钮调整顺序。" />
          </div>
          <SummaryOrderEditor items={normalized} preferences={draft} onChange={setDraft} />
          {saveError ? <p role="alert" className="trada-summary-settings__error">{saveError}</p> : null}
          <ModalActions>
            <Button onClick={() => { setDraft(defaultSummaryPreferences(defaultVisibleCount)); setSaveError('') }}>恢复默认</Button>
            <Button onClick={() => { setDraft(null); setSaveError('') }}>取消</Button>
            <Button variant="primary" onClick={savePreferences}>保存设置</Button>
          </ModalActions>
        </> : null}
      </Modal>
    </section>
  )
}

function SummaryMetric({ item, pinned }: { item: DynamicSummaryItem; pinned: boolean }) {
  const state = item.state ?? 'ready'
  const ready = state === 'ready'
  const tone: SummarySeverity | 'unknown' = ready ? (item.active === false ? 'normal' : item.severity ?? 'normal') : 'unknown'
  const status = ready ? null : item.statusLabel ?? stateLabels[state]
  const content = <>
    <span className="trada-dynamic-summary__label">{item.icon ? <span aria-hidden="true">{item.icon}</span> : null}{item.label}
      {pinned ? <Pin aria-label="优先展示" size={12} /> : null}
    </span>
    <span className="trada-dynamic-summary__value">{ready ? item.value : status}{ready && item.unit ? <small>{item.unit}</small> : null}</span>
    {item.description ? <span className="trada-dynamic-summary__description">{item.description}</span> : null}
  </>
  return <div className={`trada-dynamic-summary__item trada-dynamic-summary__item--${tone}`} data-summary-id={item.id} data-summary-state={state}>
    {item.onClick ? <button type="button" className="trada-dynamic-summary__metric" onClick={item.onClick}>{content}</button>
      : <div className="trada-dynamic-summary__metric">{content}</div>}
    {item.hint ? <span className="trada-dynamic-summary__help"><HelpTip label={`${item.label}说明`} content={item.hint} /></span> : null}
    {ready && (tone === 'critical' || tone === 'warning') ? <span className="sr-only">{tone === 'critical' ? '紧急' : '预警'}</span> : null}
  </div>
}

function manualOrder(items: readonly DynamicSummaryItem[], preferences: SummaryPreferences): string[] {
  const ids = new Set(items.map((item) => item.id))
  return [...new Set([...preferences.order.filter((id) => ids.has(id)), ...items.map((item) => item.id).filter((id) => !preferences.order.includes(id))])]
}

function SummaryOrderEditor({ items, preferences, onChange }: {
  items: readonly DynamicSummaryItem[]
  preferences: SummaryPreferences
  onChange: (preferences: SummaryPreferences) => void
}) {
  const [draggedId, setDraggedId] = useState<string | null>(null)
  const byId = new Map(items.map((item) => [item.id, item]))
  const order = manualOrder(items, preferences)
  function move(id: string, targetId: string) {
    onChange({ ...preferences, order: moveSummaryPreference(order, id, targetId) })
  }
  function setDisplay(id: string, mode: string) {
    onChange({ ...preferences,
      pinnedIds: [...preferences.pinnedIds.filter((entry) => entry !== id), ...(mode === 'pinned' ? [id] : [])],
      detailOnlyIds: [...preferences.detailOnlyIds.filter((entry) => entry !== id), ...(mode === 'details' ? [id] : [])],
    })
  }
  return <ol className="trada-summary-settings__order">
    {order.map((itemId, index) => {
      const item = byId.get(itemId)!
      return <li key={itemId} className="trada-summary-settings__row" data-dragging={draggedId === itemId || undefined}
        onDragOver={(event) => { if (draggedId && draggedId !== itemId) event.preventDefault() }}
        onDrop={(event) => { event.preventDefault(); if (draggedId) move(draggedId, itemId); setDraggedId(null) }}>
        <span className="trada-summary-settings__drag" draggable aria-hidden="true"
          onDragStart={(event) => { setDraggedId(itemId); event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', itemId) }}
          onDragEnd={() => setDraggedId(null)}><GripVertical size={16} /></span>
        <span className="trada-summary-settings__label">{item.label}</span>
        <ChoiceSelectControl label={`${item.label}展示方式`} selectedValues={[preferences.detailOnlyIds.includes(itemId) ? 'details' : preferences.pinnedIds.includes(itemId) ? 'pinned' : 'auto']}
          sortOptions={false} options={[{ value: 'auto', label: '自动展示' }, { value: 'pinned', label: '优先展示' }, { value: 'details', label: '仅展开显示' }]}
          onSelectedValuesChange={(values) => setDisplay(itemId, values[0] ?? 'auto')} />
        <div className="trada-summary-settings__move">
          <IconButton label={`上移${item.label}`} icon={<ArrowUp aria-hidden="true" size={14} />} disabled={index === 0} onClick={() => move(itemId, order[index - 1])} />
          <IconButton label={`下移${item.label}`} icon={<ArrowDown aria-hidden="true" size={14} />} disabled={index === order.length - 1} onClick={() => move(itemId, order[index + 1])} />
        </div>
      </li>
    })}
  </ol>
}

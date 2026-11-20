import { requestErrorMessage } from '../errorMessage'
import { TableActions } from '@trada/ui/layout'
import { ScrollArea } from '@trada/ui/scrollArea'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Building2, ExternalLink, Eye, KeyRound, Link2, Pencil, Plus, Save, Search, ShieldCheck, Trash2, UsersRound, Workflow, X } from 'lucide-react'
import { TextAction, Button } from '@trada/ui/controls'
import { Field, FormGrid, SelectField } from '@trada/ui/form'
import { CollapsiblePanel, Panel, useConfirmDialog } from '@trada/ui/surfaces'
import { DynamicSummary, type DynamicSummaryItem } from '@trada/ui/dynamicSummary'
import { EmptyState, ErrorState, LoadingState, SuccessState } from '@trada/ui/states'
import { useFeishuSettings } from '../../../../integrations/feishuIdentity'

import './FeishuIntegrationPage.css'

import { deleteFeishuConnectionDraft, fetchFeishuOptions, fetchFeishuStatus, readFeishuDefinition, saveDefaultFeishuConnection, saveFeishuConnection, saveFeishuConnectionDraft, subscribeFeishuApprovalEvents, verifyFeishuConnection, type FeishuConnection, type FeishuFieldMapping, type FeishuStatus } from '../api/client'

const emptyFields: FeishuFieldMapping = { company: '', reason: '', details: '', detailType: '', detailContent: '', detailDate: '', detailAmount: '', account: '', attachments: '' }
function newConnectionId(): string { return `feishu-${globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`}` }
const emptyDraft = (id = newConnectionId()) => ({ id, name: '', approvalName: '', appId: '', appSecret: '', verificationToken: '', tenantKey: '', approvalCode: '', approvalDefinitionId: '', oauthRedirectUrl: `${window.location.origin}/trada/expenses/api/feishu/oauth/callback`, enabled: true, submitMode: 'review' as 'review' | 'automatic', fields: emptyFields, categoryOptions: {} as Record<string, string> })
type EditableConnectionDraft = ReturnType<typeof emptyDraft>
function editableDraft(source: FeishuConnection | import('../api/client').FeishuConnectionDraft | undefined, id: string): EditableConnectionDraft {
  return source ? {
    id: source.id ?? id,
    name: source.name,
    approvalName: source.approvalName ?? '',
    appId: source.appId ?? '',
    appSecret: '',
    verificationToken: '',
    tenantKey: source.tenantKey ?? '',
    approvalCode: source.approvalCode ?? '',
    approvalDefinitionId: source.approvalDefinitionId ?? '',
    oauthRedirectUrl: source.oauthRedirectUrl ?? '',
    enabled: source.enabled,
    submitMode: source.submitMode,
    fields: source.fields ?? emptyFields,
    categoryOptions: source.categoryOptions ?? {},
  } : emptyDraft(id || undefined)
}
const MASKED_APP_SECRET = '••••••••••••'
const UNSUPPORTED_NATIVE_ACCOUNT_MESSAGE = '飞书创建审批实例 API 不支持原生“收款账户（account）”控件。请先在飞书审批定义中改用多行文本控件“报销款收款账户”，再重新读取、保存并校验审批定义。'
function message(error: unknown) { return requestErrorMessage(error, '操作失败') }
function draftSignature(value: ReturnType<typeof emptyDraft>) { return JSON.stringify(value) }
function hasMeaningfulDraft(value: ReturnType<typeof emptyDraft>) {
  return [value.name, value.approvalName, value.appId, value.appSecret, value.verificationToken, value.tenantKey, value.approvalCode, value.approvalDefinitionId, ...Object.values(value.fields), ...Object.values(value.categoryOptions)].some((entry) => entry.trim())
}

export function FeishuIntegrationPage({ categories, isPlatformAdmin, onOpenIdentityMappings, onRegisterLeaveGuard, onConnectionChange, preferredConnectionId = '' }: { categories: string[]; isPlatformAdmin: boolean; preferredConnectionId?: string; onConnectionChange?: (connectionId: string) => void; onOpenIdentityMappings?: (connectionId: string) => void; onRegisterLeaveGuard?: (guard: (() => Promise<boolean>) | null) => void }) {
  const feishuSettings = useFeishuSettings()
  const compactAdminView = isPlatformAdmin && new URLSearchParams(window.location.search).get('integrationEmbed') === '1'
  const ConnectionPanel = compactAdminView ? Panel : CollapsiblePanel
  const [status, setStatus] = useState<FeishuStatus | null>(null)
  const [loading, setLoading] = useState(true)
  const [statusReadFailed, setStatusReadFailed] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [reimbursementTypeOptions, setReimbursementTypeOptions] = useState<Array<{ value: string; label: string }>>([])
  const [draft, setDraft] = useState(emptyDraft)
  const [selectedConnectionId, setSelectedConnectionId] = useState(preferredConnectionId)
  const [isEditingConnection, setIsEditingConnection] = useState(false)
  const [appSecretEditing, setAppSecretEditing] = useState(false)
  const [verificationTokenEditing, setVerificationTokenEditing] = useState(false)
  const [draftSaveState, setDraftSaveState] = useState<'idle' | 'restored' | 'saving' | 'saved' | 'error'>('idle')
  const [draftSavedAt, setDraftSavedAt] = useState('')
  const draftRef = useRef(draft)
  const initializedRef = useRef(false)
  const lastSavedDraftSignatureRef = useRef('')
  const draftSaveInFlightRef = useRef<Promise<boolean> | null>(null)
  const formalSaveInFlightRef = useRef(false)
  const loadSequenceRef = useRef(0)
  const loadedConnectionIdRef = useRef('')
  const statusRef = useRef<FeishuStatus | null>(null)
  const { confirm, confirmDialog } = useConfirmDialog()

  useEffect(() => { draftRef.current = draft }, [draft])

  const persistDraft = useCallback(async (): Promise<boolean> => {
    if (!isPlatformAdmin || !initializedRef.current || formalSaveInFlightRef.current) return true
    let signature = draftSignature(draftRef.current)
    if (signature === lastSavedDraftSignatureRef.current) return true
    if (draftSaveInFlightRef.current) {
      if (!await draftSaveInFlightRef.current) return false
      signature = draftSignature(draftRef.current)
      if (signature === lastSavedDraftSignatureRef.current) return true
    }
    const payload = draftRef.current
    const hasStoredSubject = Boolean(statusRef.current?.connections.some((entry) => entry.id === payload.id))
    const hasStoredDraft = Boolean(statusRef.current?.connectionDrafts?.some((entry) => entry.id === payload.id))
    if (!hasStoredSubject && !hasStoredDraft && !hasMeaningfulDraft(payload)) {
      lastSavedDraftSignatureRef.current = signature
      setDraftSaveState('idle')
      return true
    }
    setDraftSaveState('saving')
    const request = saveFeishuConnectionDraft(payload).then(({ draft: saved }) => {
      lastSavedDraftSignatureRef.current = signature
      setDraftSavedAt(saved.updatedAt)
      setDraftSaveState('saved')
      return true
    }).catch((cause) => {
      setDraftSaveState('error')
      setError(message(cause))
      return false
    }).finally(() => { draftSaveInFlightRef.current = null })
    draftSaveInFlightRef.current = request
    return request
  }, [isPlatformAdmin])

  useEffect(() => { onRegisterLeaveGuard?.(persistDraft); return () => onRegisterLeaveGuard?.(null) }, [onRegisterLeaveGuard, persistDraft])

  useEffect(() => {
    if (!isPlatformAdmin || !isEditingConnection || draftSignature(draft) === lastSavedDraftSignatureRef.current) return
    const guard = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = '' }
    window.addEventListener('beforeunload', guard)
    return () => window.removeEventListener('beforeunload', guard)
  }, [draft, isEditingConnection, isPlatformAdmin])

  const load = useCallback(async () => {
    const sequence = ++loadSequenceRef.current
    if (!statusRef.current) setLoading(true)
    setError('')
    try {
      const next = await fetchFeishuStatus(); if (sequence !== loadSequenceRef.current) return; setStatus(next); statusRef.current = next
      const nextConnections = next.connections
      const nextDrafts = next.connectionDrafts ?? []
      const selectedPersistedDraft = nextDrafts.some((entry) => entry.id === selectedConnectionId)
      const selectedEphemeralDraft = isPlatformAdmin
        && Boolean(selectedConnectionId)
        && selectedConnectionId === draftRef.current.id
        && !nextConnections.some((connection) => connection.id === selectedConnectionId)
        && !selectedPersistedDraft
      const selectedId = selectedEphemeralDraft || selectedPersistedDraft || nextConnections.some((connection) => connection.id === selectedConnectionId) ? selectedConnectionId : next.defaultConnectionId || nextConnections[0]?.id || ''
      setSelectedConnectionId(selectedId)
      const connection = nextConnections.find((entry) => entry.id === selectedId)
      if (isPlatformAdmin && !selectedEphemeralDraft) {
        const preserveDirtyDraft = loadedConnectionIdRef.current === selectedId
          && draftSignature(draftRef.current) !== lastSavedDraftSignatureRef.current
        if (!preserveDirtyDraft) {
          const source = nextDrafts.find((entry) => entry.id === selectedId) ?? connection
          const restored = editableDraft(source, selectedId)
          setDraft(restored); draftRef.current = restored; lastSavedDraftSignatureRef.current = draftSignature(restored)
          if (loadedConnectionIdRef.current !== selectedId) {
            setAppSecretEditing(false)
            setVerificationTokenEditing(false)
            loadedConnectionIdRef.current = selectedId
          }
          const selectedDraft = nextDrafts.find((entry) => entry.id === selectedId)
          setDraftSavedAt(selectedDraft?.updatedAt ?? ''); setDraftSaveState(selectedDraft ? 'restored' : 'idle'); initializedRef.current = true
        }
      }
      const options = connection?.enabled && selectedId ? await fetchFeishuOptions(selectedId) : { accountOptions: [], accountWidgetType: '', categoryOptions: [] }
      if (sequence !== loadSequenceRef.current) return
      setReimbursementTypeOptions(options.categoryOptions)
      setStatusReadFailed(false)
    } catch (cause) { if (sequence === loadSequenceRef.current) { setStatusReadFailed(true); setError(message(cause)) } } finally { if (sequence === loadSequenceRef.current) setLoading(false) }
  }, [isPlatformAdmin, selectedConnectionId])
  useEffect(() => { void load() }, [load])
  useEffect(() => {
    const refresh = () => { void load() }
    window.addEventListener('trada:feishu-identity-changed',refresh)
    return () => window.removeEventListener('trada:feishu-identity-changed',refresh)
  },[load])
  useEffect(() => {
    if (!isPlatformAdmin || !isEditingConnection || !initializedRef.current || draftSignature(draft) === lastSavedDraftSignatureRef.current) return
    const timer = window.setTimeout(() => { void persistDraft() }, 750)
    return () => window.clearTimeout(timer)
  }, [draft, isEditingConnection, isPlatformAdmin, persistDraft])
  useEffect(() => {
    if (!isPlatformAdmin || !isEditingConnection) return
    const timer = window.setInterval(() => { void persistDraft() }, 10_000)
    const flush = () => { void persistDraft() }
    window.addEventListener('pagehide', flush)
    return () => { window.clearInterval(timer); window.removeEventListener('pagehide', flush); flush() }
  }, [isEditingConnection, isPlatformAdmin, persistDraft])
  async function selectConnection(connectionId: string) {
    if (isEditingConnection && isPlatformAdmin && !await persistDraft()) return
    const storedDraft = statusDrafts.find((entry) => entry.id === connectionId)
    const storedConnection = statusConnections.find((entry) => entry.id === connectionId)
    const nextDraft = editableDraft(storedDraft ?? storedConnection, connectionId)
    setDraft(nextDraft)
    draftRef.current = nextDraft
    lastSavedDraftSignatureRef.current = draftSignature(nextDraft)
    loadedConnectionIdRef.current = connectionId
    initializedRef.current = true
    setDraftSavedAt(storedDraft?.updatedAt ?? '')
    setDraftSaveState(storedDraft ? 'restored' : 'idle')
    setAppSecretEditing(false)
    setVerificationTokenEditing(false)
    setSelectedConnectionId(connectionId)
    onConnectionChange?.(connectionId)
    setIsEditingConnection(false)
  }
  async function createConnection() {
    if (isEditingConnection && isPlatformAdmin && !await persistDraft()) return
    const id = newConnectionId()
    initializedRef.current = true
    setSelectedConnectionId(id)
    setIsEditingConnection(true)
    const next = emptyDraft(id)
    setDraft(next)
    draftRef.current = next
    lastSavedDraftSignatureRef.current = ''
    setDraftSaveState('idle')
  }
  function field(key: keyof FeishuFieldMapping, value: string) { setDraft((current) => ({ ...current, fields: { ...current.fields, [key]: value } })) }
  async function saveConnection() {
    formalSaveInFlightRef.current = true; setSaving(true); setError(''); setNotice('')
    try {
      if (draftSaveInFlightRef.current && !await draftSaveInFlightRef.current) return
      await saveFeishuConnection(draftRef.current)
      lastSavedDraftSignatureRef.current = draftSignature(draftRef.current); setDraftSaveState('idle'); setDraftSavedAt('')
      setAppSecretEditing(false); setVerificationTokenEditing(false)
      setIsEditingConnection(false)
      setNotice(`飞书集成“${draftRef.current.name}”已加密保存。请继续执行“校验审批定义”。`); await load()
    } catch (cause) { setError(message(cause)) } finally { formalSaveInFlightRef.current = false; setSaving(false) }
  }
  async function stopEditing() {
    if (!await persistDraft()) return
    setIsEditingConnection(false)
    setAppSecretEditing(false)
    setVerificationTokenEditing(false)
    setNotice('已退出编辑；未正式保存的内容仍保留在管理员草稿中。')
  }
  async function verify() { if (!selectedConnectionId) return; setSaving(true); setError(''); setNotice(''); try { const result = await verifyFeishuConnection(selectedConnectionId); setNotice(`校验通过：${result.definitionName || result.approvalCode}，已确认 ${result.checkedFields} 个控件 ID。`) } catch (cause) { setError(message(cause)) } finally { setSaving(false) } }
  async function subscribeEvents() { if (!selectedConnectionId) return; setSaving(true); setError(''); setNotice(''); try { const result = await subscribeFeishuApprovalEvents(selectedConnectionId); setNotice(`已订阅审批 ${result.approvalCode} 的状态事件。Expenses 将同步审批状态。`) } catch (cause) { setError(message(cause)) } finally { setSaving(false) } }
  async function readDefinition() {
    setSaving(true); setError(''); setNotice('')
    try {
      if (!await persistDraft()) return
      const result = await readFeishuDefinition(selectedConnectionId)
      if (result.accountWidgetType === 'account') throw new Error(UNSUPPORTED_NATIVE_ACCOUNT_MESSAGE)
      const nextDraft = { ...draftRef.current, approvalName: result.definitionName, fields: result.fields, categoryOptions: { ...draftRef.current.categoryOptions, ...result.categoryOptions } }
      draftRef.current = nextDraft; setDraft(nextDraft); setReimbursementTypeOptions(result.categoryChoices)
      const companyNotice = result.fields.company ? `“所属公司”已绑定当前主体流程，并会在每次提交前动态读取 ${result.companyChoices?.length ?? 0} 个选项。` : ''
      setNotice(['textarea', 'input'].includes(result.accountWidgetType)
          ? `已读取审批定义“${result.definitionName || result.approvalCode}”并识别“报销款收款账户”文本控件。${companyNotice}每位用户需在报销工作台右上角维护本人的收款信息。`
          : `已读取审批定义“${result.definitionName || result.approvalCode}”，自动填充审批控件 ID。${companyNotice}请检查分类映射后保存。`)
    } catch (cause) { setError(message(cause)) } finally { setSaving(false) }
  }
  async function makeDefaultConnection(connectionId: string) {
    setSaving(true); setError(''); setNotice('')
    try {
      await saveDefaultFeishuConnection(connectionId)
      setStatus((current) => current ? { ...current, defaultConnectionId: connectionId, defaultConnectionResolution: 'saved' } : current)
      setNotice(`已将“${statusConnections.find((entry) => entry.id === connectionId)?.name || '当前飞书'}”设为默认报销流程。`)
    } catch (cause) { setError(message(cause)) } finally { setSaving(false) }
  }
  async function deleteDraft(connectionId: string, name: string) {
    const confirmed = await confirm({
      title: '删除飞书主体草稿？',
      message: `将删除“${name || '未命名飞书主体'}”的草稿配置。正式启用的飞书主体不会被删除。`,
      impact: ['草稿中的主体名称、凭据和字段映射将被清除。', '此操作不会解除任何已启用主体的账号匹配。'],
      confirmLabel: '删除草稿',
    })
    if (!confirmed) return
    formalSaveInFlightRef.current = true
    setSaving(true); setError(''); setNotice('')
    try {
      if (draftSaveInFlightRef.current && !await draftSaveInFlightRef.current) return
      await deleteFeishuConnectionDraft(connectionId)
      setNotice(`草稿“${name || '未命名飞书主体'}”已删除。`)
      const nextStatus = statusRef.current ? {
        ...statusRef.current,
        connectionDrafts: statusRef.current.connectionDrafts?.filter((entry) => entry.id !== connectionId),
      } : null
      statusRef.current = nextStatus
      setStatus(nextStatus)
      if (selectedConnectionId === connectionId) {
        const fallbackConnection = nextStatus?.connections[0]
        const fallback = fallbackConnection?.id ?? ''
        const nextDraft = editableDraft(fallbackConnection, fallback)
        setSelectedConnectionId(fallback)
        setIsEditingConnection(false)
        setDraft(nextDraft)
        draftRef.current = nextDraft
        lastSavedDraftSignatureRef.current = draftSignature(nextDraft)
        initializedRef.current = Boolean(fallback)
        loadedConnectionIdRef.current = fallback
        setDraftSavedAt('')
        setDraftSaveState('idle')
      } else {
        await load()
      }
    } catch (cause) { setError(message(cause)) } finally { formalSaveInFlightRef.current = false; setSaving(false) }
  }
  const statusConnections = status?.connections ?? []
  const statusIdentities = status?.identities ?? []
  const statusDrafts = status?.connectionDrafts ?? []
  const draftOnlyConnections = statusDrafts.filter((entry): entry is typeof entry & { id: string } => Boolean(entry.id) && !statusConnections.some((connection) => connection.id === entry.id))
    .map((entry) => ({ ...entry, unsaved: true as const }))
  const persistedConnectionOptions = [...statusConnections, ...draftOnlyConnections.map((entry) => ({ id: entry.id, name: `${entry.name || '未命名飞书集成'}（草稿）`, enabled: entry.enabled, submitMode: entry.submitMode }))]
  const unsavedConnection = selectedConnectionId && !persistedConnectionOptions.some((entry) => entry.id === selectedConnectionId)
    ? { id: selectedConnectionId, name: draft.name || '未命名飞书集成', approvalName: draft.approvalName, appId: draft.appId, approvalCode: draft.approvalCode, enabled: draft.enabled, updatedAt: '', unsaved: true }
    : null
  const connectionRows = [...statusConnections, ...draftOnlyConnections, ...(unsavedConnection ? [unsavedConnection] : [])]
  const connection = statusConnections.find((entry) => entry.id === selectedConnectionId)
  const identityConnections = statusConnections.filter((entry) => entry.enabled)
  const connectionDraft = statusDrafts.find((entry) => entry.id === selectedConnectionId)
  const appSecretConfigured = Boolean(connection?.hasAppSecret || connectionDraft?.appSecretConfigured)
  const verificationTokenConfigured = Boolean(connection?.hasVerificationToken || connectionDraft?.verificationTokenConfigured)
  const eventCallbackUrl = `${window.location.origin}/trada/expenses/api/integrations/feishu/events/${encodeURIComponent(selectedConnectionId)}`
  const selectedSummary = connectionRows.find((entry) => entry.id === selectedConnectionId)
  const defaultConnection = statusConnections.find((entry) => entry.id === status?.defaultConnectionId)
  const matchedConnections = identityConnections.filter((entry) => statusIdentities.some((identity) => identity.connectionId === entry.id))
  const selectedIdentity = statusIdentities.find((entry) => entry.connectionId === selectedConnectionId)
  const matchedEnabledCount = identityConnections.filter((connection) => statusIdentities.some((identity) => identity.connectionId === connection.id)).length
  const eventSyncAttention = (status?.eventSync?.pending ?? 0) + (status?.eventSync?.failed ?? 0)
  const summaryState = statusReadFailed ? status ? 'stale' : 'error' : status ? 'ready' : 'unknown'
  const summaryItems: DynamicSummaryItem[] = [
    { id: 'enabled-subjects', label: '可用飞书主体', value: `${identityConnections.length} 个`, severity: identityConnections.length ? 'normal' : 'warning', state: summaryState, active: identityConnections.length === 0, priority: 1 },
    { id: 'matched-subjects', label: '已匹配账号主体', value: `${matchedEnabledCount} 个`, severity: identityConnections.length && matchedEnabledCount === 0 ? 'warning' : 'normal', state: summaryState, active: identityConnections.length > matchedEnabledCount, priority: 2 },
    { id: 'default-subject', label: '默认报销流程', value: defaultConnection?.name || '未设置', severity: defaultConnection ? 'normal' : 'warning', state: summaryState, active: !defaultConnection, priority: 3 },
    { id: 'subject-configurations', label: '已保存主体', value: `${statusConnections.length} 个`, state: summaryState, active: statusConnections.length > 0, priority: 4 },
    { id: 'approval-sync', label: '审批同步待处理', value: `${eventSyncAttention} 项`, severity: eventSyncAttention ? 'attention' : 'normal', state: summaryState, active: eventSyncAttention > 0, priority: 5 },
  ]

  if (loading) return <LoadingState message="正在读取飞书集成配置..." />
  return <div className={`feishu-integration${compactAdminView ? ' feishu-integration--compact' : ''}`}>
    {error ? <ErrorState message={error} action={<Button onClick={() => setError('')}>关闭</Button>} /> : null}
    {notice ? <SuccessState message={notice} /> : null}
    {!compactAdminView ? <><DynamicSummary defaultVisibleCount={5} items={summaryItems} preferenceKey="feishu" scopeLabel="当前账号与飞书主体" title="飞书提交摘要" />
    <Panel title="我的飞书" titleHint="每个飞书主体分别匹配对应账号；Expenses 统一整理发票，并提交到该主体的审批流程。">
      {!identityConnections.length ? <EmptyState message="暂无可用的飞书主体，请联系管理员。" /> : <div className="feishu-subject-grid">{identityConnections.map((subject) => {
        const subjectIdentity = statusIdentities.find((entry) => entry.connectionId === subject.id)
        const isDefault = status?.defaultConnectionId === subject.id
        return <article className={`feishu-subject-card${isDefault ? ' is-default' : ''}`} key={subject.id}>
          <div className="feishu-subject-card__body">
            <div className="feishu-subject-card__header"><span className="feishu-subject-card__icon"><Building2 size={18} /></span><div><strong>{subject.name}</strong><span><Workflow size={13} />审批流程：{subject.approvalName || '尚未读取'}</span></div>{isDefault ? <span className="feishu-status-chip feishu-status-chip--success">默认报销流程</span> : null}</div>
            <div className="feishu-subject-card__account"><span className={subjectIdentity ? 'feishu-status-chip feishu-status-chip--success' : 'feishu-status-chip'}>{subjectIdentity ? '已匹配' : '未匹配'}</span><div><strong>{subjectIdentity ? `对应飞书账号：${subjectIdentity.feishuUserName || '已匹配账号'}` : '尚未匹配飞书账号'}</strong><span>{subjectIdentity?.adminManaged ? '该账号匹配由管理员统一配置。' : `绑定当前 Trada 账号在“${subject.name}”中的飞书账号。`}</span></div></div>
          </div>
          <div className="feishu-subject-card__actions">{subjectIdentity?.adminManaged ? <span>如需调整请联系管理员</span> : <Button disabled={!feishuSettings} icon={<Link2 size={15} />} onClick={() => feishuSettings?.open({module:'expenses',connectionId:subject.id,tenantKey:subject.tenantKey,onConnected:()=>void load()})}>{subjectIdentity ? '重新匹配账号' : '匹配飞书账号'}</Button>}{subjectIdentity && !isDefault ? <Button disabled={saving} onClick={() => void makeDefaultConnection(subject.id)}>设为默认报销流程</Button> : null}</div>
        </article>
      })}</div>}
    </Panel></> : null}
    {isPlatformAdmin ? <ConnectionPanel title={compactAdminView ? '飞书主体配置' : '飞书集成'} defaultOpen actions={compactAdminView ? <Button icon={<Plus size={15} />} variant="primary" onClick={() => void createConnection()}>新增飞书主体</Button> : undefined}>
      {compactAdminView ? <div className="feishu-business-preferences">
        <SelectField ariaLabel="默认报销流程" label="默认报销流程" emptyLabel={matchedConnections.length ? '请选择报销流程' : '暂无已匹配流程'} disabled={saving || statusReadFailed || !matchedConnections.length} options={matchedConnections.map((entry) => ({ value: entry.id, label: `${entry.name} / ${entry.approvalName || '尚未读取'}` }))} sortOptions={false} value={status?.defaultConnectionId ?? ''} onChange={(value) => void makeDefaultConnection(value)} />
        {connection?.enabled ? <div className="feishu-business-preferences__identity"><span>{selectedIdentity ? '当前主体已匹配' : '当前主体未匹配'}</span>{selectedIdentity?.adminManaged ? <span>由管理员统一配置</span> : <Button disabled={!feishuSettings || statusReadFailed} icon={<Link2 size={15} />} onClick={() => feishuSettings?.open({ module: 'expenses', connectionId: connection.id, tenantKey: connection.tenantKey, onConnected: () => void load() })}>{selectedIdentity ? '重新匹配账号' : '匹配飞书账号'}</Button>}</div> : null}
        {eventSyncAttention > 0 ? <span className="feishu-business-preferences__attention">审批同步待处理 {eventSyncAttention} 项</span> : null}
      </div> : null}
      <section className="feishu-connections" aria-label={compactAdminView ? '飞书主体列表' : undefined} aria-labelledby={compactAdminView ? undefined : 'feishu-connections-heading'}>
        {compactAdminView ? null : <div className="feishu-connections__heading">
          <div><h3 id="feishu-connections-heading">飞书主体配置</h3></div>
          <Button icon={<Plus size={15} />} variant="primary" onClick={() => void createConnection()}>新增飞书主体</Button>
        </div>}
        {connectionRows.length ? <ScrollArea className="trada-table-scroll-area" viewportClassName="table-wrap table-viewport" ><table>
          <thead><tr><th>飞书主体</th><th>审批流程</th><th>App ID</th><th>状态</th><th>更新时间</th><th>操作</th></tr></thead>
          <tbody>{connectionRows.map((entry) => <tr className={entry.id === selectedConnectionId ? 'is-selected' : undefined} key={entry.id}>
            <td><strong>{entry.name || '未命名飞书主体'}</strong>{'unsaved' in entry && entry.unsaved ? <small>{entry.updatedAt ? '已保存草稿，未正式启用' : '未正式保存'}</small> : null}</td>
            <td>{entry.approvalName || <span className="feishu-muted">尚未读取</span>}</td>
            <td><code>{entry.appId || '未填写'}</code></td>
            <td>{'unsaved' in entry && entry.unsaved ? <span className="feishu-status-chip">草稿</span> : <span className={entry.enabled ? 'feishu-status-chip feishu-status-chip--success' : 'feishu-status-chip'}>{entry.enabled ? '已启用' : '已停用'}</span>}</td>
            <td>{entry.updatedAt ? new Date(entry.updatedAt).toLocaleString('zh-CN') : '-'}</td>
            <td><TableActions><TextAction icon={<Eye size={14} />} onClick={() => void selectConnection(entry.id)}>打开配置</TextAction>{'unsaved' in entry && entry.unsaved && entry.updatedAt ? <TextAction icon={<Trash2 size={14} />} danger onClick={() => void deleteDraft(entry.id, entry.name)}>删除草稿</TextAction> : null}{'unsaved' in entry && entry.unsaved ? null : <TextAction icon={<UsersRound size={14} />} onClick={() => onOpenIdentityMappings?.(entry.id)}>账号绑定管理</TextAction>}</TableActions></td>
          </tr>)}</tbody>
        </table></ScrollArea> : <EmptyState message="还没有飞书主体。点击“新增飞书主体”开始配置。" />}
      </section>
      {selectedSummary ? <section className={`feishu-config-workspace${isEditingConnection ? ' is-editing' : ''}`} aria-labelledby="feishu-config-workspace-heading">
        <header className="feishu-config-workspace__header">
          <div><h3 id="feishu-config-workspace-heading">{draft.name || selectedSummary.name || '新飞书主体'}</h3><p>{isEditingConnection ? '编辑期间会自动保存管理员草稿；只有点击“保存加密配置”才会正式启用更改。' : '配置默认锁定，避免误改凭据和审批映射。'}</p></div>
          <div className="feishu-config-workspace__actions">
            {isEditingConnection ? <><span className="feishu-status-chip">编辑中</span><Button disabled={saving} icon={<X size={15} />} onClick={() => void stopEditing()}>退出编辑</Button></> : <Button icon={<Pencil size={15} />} variant="primary" onClick={() => setIsEditingConnection(true)}>编辑配置</Button>}
          </div>
        </header>
        <div className="feishu-config-overview">
          <div><span>审批流程</span><strong>{draft.approvalName || selectedSummary.approvalName || '尚未读取'}</strong></div>
          <div><span>App ID</span><strong>{draft.appId || selectedSummary.appId || '未填写'}</strong></div>
          <div><span>连接状态</span><strong>{draft.enabled ? '已启用' : '已停用'}</strong></div>
          <div><span>提交模式</span><strong>{draft.submitMode === 'automatic' ? '自动提交' : '提交前确认'}</strong></div>
        </div>
        {isEditingConnection ? <div className="feishu-config-editor">
          <div className="feishu-config-statuses"><strong>正在编辑：{draft.name || '新飞书主体'}</strong><div className={`feishu-draft-status feishu-draft-status--${draftSaveState}`} role="status">{draftSaveState === 'restored' ? `已恢复未提交草稿（${new Date(draftSavedAt).toLocaleString('zh-CN')}）` : draftSaveState === 'saving' ? '正在自动保存草稿…' : draftSaveState === 'saved' ? `草稿已自动保存（${new Date(draftSavedAt).toLocaleString('zh-CN')}）` : draftSaveState === 'error' ? '草稿自动保存失败，请重试。' : '填写内容后会自动保存草稿；空白主体不会生成草稿。'}</div>{status?.eventSync && (status.eventSync.pending > 0 || status.eventSync.failed > 0) ? <div className="feishu-draft-status" role="status">事件同步异常：待处理 {status.eventSync.pending} 条，已停止重试 {status.eventSync.failed} 条。</div> : null}</div>
          <section aria-labelledby="feishu-connection-heading" className="feishu-config-section">
            <div className="feishu-config-section__heading"><span>1</span><div><h3 id="feishu-connection-heading">基础信息与安全凭据</h3><p>主体名称、应用凭据和 Approval Code 都只属于当前飞书。</p></div></div>
            <div className="feishu-config-section__content">
              <FormGrid variant="default">
                <div><Field id="feishu-name" label="飞书主体名称" value={draft.name} onChange={(value) => setDraft((current) => ({ ...current, name: value }))} /><small className="feishu-field-help">填写可区分的组织名称，例如“总部飞书”或“华东飞书”，不要填写审批流程名称。</small></div>
                <Field id="feishu-approval-name" label="审批流程名称（读取后自动显示）" readOnly value={draft.approvalName || '尚未读取审批定义'} onChange={() => undefined} />
                <Field id="feishu-app-id" label="App ID" value={draft.appId} onChange={(value) => setDraft((current) => ({ ...current, appId: value }))} />
                <Field id="feishu-approval" label="Approval Code" value={draft.approvalCode} onChange={(value) => setDraft((current) => ({ ...current, approvalCode: value }))} />
                <SelectField ariaLabel="连接状态" label="连接状态" options={[{ value: 'enabled', label: '启用' }, { value: 'disabled', label: '停用' }]} sortOptions={false} value={draft.enabled ? 'enabled' : 'disabled'} onChange={(value) => setDraft((current) => ({ ...current, enabled: value === 'enabled' }))} />
                <SelectField ariaLabel="提交模式" label="提交模式" options={[{ value: 'review', label: '提交前确认' }, { value: 'automatic', label: '自动提交' }]} sortOptions={false} value={draft.submitMode} onChange={(value) => setDraft((current) => ({ ...current, submitMode: value as 'review' | 'automatic' }))} />
              </FormGrid>
              <div className="feishu-secret-grid">
                <div className="feishu-credential-field">{appSecretConfigured && !appSecretEditing ? <>
                  <Field disabled id="feishu-app-secret" label="App Secret（已加密保存）" readOnly value={MASKED_APP_SECRET} onChange={() => undefined} />
                  <Button icon={<KeyRound size={15} />} onClick={() => setAppSecretEditing(true)}>重新填写 App Secret</Button>
                </> : <>
                  <Field autoComplete="new-password" id="feishu-app-secret" label={appSecretConfigured ? '新 App Secret' : 'App Secret'} type="password" value={draft.appSecret} onChange={(value) => setDraft((current) => ({ ...current, appSecret: value }))} />
                  {appSecretConfigured ? <Button icon={<X size={15} />} onClick={() => { setDraft((current) => ({ ...current, appSecret: '' })); setAppSecretEditing(false) }}>取消更换</Button> : null}
                </>}</div>
                <div className="feishu-credential-field">{verificationTokenConfigured && !verificationTokenEditing ? <>
                  <Field disabled id="feishu-verification-token" label="Verification Token（已加密保存）" readOnly value={MASKED_APP_SECRET} onChange={() => undefined} />
                  <Button icon={<KeyRound size={15} />} onClick={() => setVerificationTokenEditing(true)}>重新填写 Verification Token</Button>
                </> : <>
                  <Field autoComplete="new-password" id="feishu-verification-token" label={verificationTokenConfigured ? '新 Verification Token' : 'Verification Token'} type="password" value={draft.verificationToken} onChange={(value) => setDraft((current) => ({ ...current, verificationToken: value }))} />
                  {verificationTokenConfigured ? <Button icon={<X size={15} />} onClick={() => { setDraft((current) => ({ ...current, verificationToken: '' })); setVerificationTokenEditing(false) }}>取消更换 Verification Token</Button> : null}
                </>}</div>
              </div>
              <details className="feishu-config-details">
                <summary>高级连接信息</summary>
                <FormGrid variant="default">
                  <Field id="feishu-tenant" label="Tenant Key（可选）" value={draft.tenantKey} onChange={(value) => setDraft((current) => ({ ...current, tenantKey: value }))} />
                  <Field id="feishu-callback" label="OAuth 回调地址" value={draft.oauthRedirectUrl} onChange={(value) => setDraft((current) => ({ ...current, oauthRedirectUrl: value }))} />
                  <Field id="feishu-event-callback" label="事件回调地址" readOnly value={eventCallbackUrl} onChange={() => undefined} />
                </FormGrid>
              </details>
            </div>
          </section>
          <section aria-labelledby="feishu-fields-heading" className="feishu-config-section">
            <div className="feishu-config-section__heading"><span>2</span><div><h3 id="feishu-fields-heading">审批控件映射</h3><p>审批模板字段变更时再检查。</p></div></div>
            <details className="feishu-config-details feishu-config-section__content">
              <summary>显示审批控件 ID</summary>
              <FormGrid variant="default">
                {([['company', '所属公司（当前主体可选）'], ['reason', '报销事由'], ['details', '费用明细'], ['detailType', '明细 / 报销类型'], ['detailContent', '明细 / 内容'], ['detailDate', '明细 / 日期'], ['detailAmount', '明细 / 金额'], ['account', '报销款收款账户'], ['attachments', '附件']] as Array<[keyof FeishuFieldMapping, string]>).map(([key, label]) => <Field id={`feishu-field-${key}`} key={key} label={`${label}控件 ID`} value={draft.fields[key] ?? ''} onChange={(value) => field(key, value)} />)}
              </FormGrid>
            </details>
          </section>
          <section aria-labelledby="feishu-categories-heading" className="feishu-config-section">
            <div className="feishu-config-section__heading"><span>3</span><div><h3 id="feishu-categories-heading">报销类型映射</h3><p>为本地自动分类或历史类目配置对应选项。工作台直接读取飞书表单中的费用类型。</p></div></div>
            <div className="feishu-config-section__content"><FormGrid variant="default">{categories.map((category) => reimbursementTypeOptions.length ? <SelectField ariaLabel={category} emptyLabel="请选择飞书报销类型" key={category} label={category} options={reimbursementTypeOptions} sortOptions={false} value={draft.categoryOptions[category] ?? ''} onChange={(value) => setDraft((current) => ({ ...current, categoryOptions: { ...current.categoryOptions, [category]: value } }))} /> : <Field id={`feishu-category-${category}`} key={category} label={`${category}选项 ID（首次连接）`} value={draft.categoryOptions[category] ?? ''} onChange={(value) => setDraft((current) => ({ ...current, categoryOptions: { ...current.categoryOptions, [category]: value } }))} />)}</FormGrid></div>
          </section>
          <div className="feishu-actions"><div><Button disabled={saving} icon={<Search size={15} />} onClick={() => void readDefinition()}>读取审批定义</Button><Button disabled={saving || !connection} icon={<ShieldCheck size={15} />} onClick={() => void verify()}>校验审批定义</Button><Button disabled={saving || !connection || !verificationTokenConfigured} icon={<ShieldCheck size={15} />} onClick={() => void subscribeEvents()}>订阅审批事件</Button><a href="https://open.feishu.cn/app" rel="noreferrer" target="_blank"><ExternalLink size={14} />打开飞书开放平台</a></div><Button disabled={saving} icon={<Save size={15} />} variant="primary" onClick={() => void saveConnection()} loading={saving}>保存加密配置</Button></div>
        </div> : null}
      </section> : null}
      {confirmDialog}
    </ConnectionPanel> : null}
  </div>
}

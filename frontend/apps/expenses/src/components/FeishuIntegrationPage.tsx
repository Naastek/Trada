import { useCallback, useEffect, useRef, useState } from 'react'
import { Building2, ExternalLink, Eye, KeyRound, Link2, Pencil, Plus, Save, Search, ShieldCheck, Trash2, UsersRound, Workflow, X } from 'lucide-react'
import { Button } from '@trada/ui/controls'
import { Field, FormGrid, NativeSelectField } from '@trada/ui/form'
import { CollapsiblePanel, Panel, useConfirmDialog } from '@trada/ui/surfaces'
import { EmptyState, ErrorState, LoadingState, SuccessState } from '@trada/ui/states'

import { deleteFeishuConnectionDraft, feishuAuthorizeUrl, fetchFeishuOptions, fetchFeishuStatus, readFeishuDefinition, saveDefaultFeishuConnection, saveFeishuConnection, saveFeishuConnectionDraft, subscribeFeishuApprovalEvents, syncFeishuNativeAccount, verifyFeishuConnection, type FeishuConnection, type FeishuFieldMapping, type FeishuStatus } from '../api/client'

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
function message(error: unknown) { return error instanceof Error ? error.message : '操作失败' }
function draftSignature(value: ReturnType<typeof emptyDraft>) { return JSON.stringify(value) }
function hasMeaningfulDraft(value: ReturnType<typeof emptyDraft>) {
  return [value.name, value.approvalName, value.appId, value.appSecret, value.verificationToken, value.tenantKey, value.approvalCode, value.approvalDefinitionId, ...Object.values(value.fields), ...Object.values(value.categoryOptions)].some((entry) => entry.trim())
}

export function FeishuIntegrationPage({ categories, isPlatformAdmin, onOpenIdentityMappings }: { categories: string[]; isPlatformAdmin: boolean; onOpenIdentityMappings?: (connectionId: string) => void }) {
  const [status, setStatus] = useState<FeishuStatus | null>(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [reimbursementTypeOptions, setReimbursementTypeOptions] = useState<Array<{ value: string; label: string }>>([])
  const [accountWidgetTypes, setAccountWidgetTypes] = useState<Record<string, string>>({})
  const [approvalSerialIds, setApprovalSerialIds] = useState<Record<string, string>>({})
  const [draft, setDraft] = useState(emptyDraft)
  const [selectedConnectionId, setSelectedConnectionId] = useState('')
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

  const load = useCallback(async () => {
    const sequence = ++loadSequenceRef.current
    if (!statusRef.current) setLoading(true)
    setError('')
    try {
      const next = await fetchFeishuStatus(); if (sequence !== loadSequenceRef.current) return; setStatus(next); statusRef.current = next
      const nextConnections = next.connections ?? ((next as unknown as { connection?: FeishuConnection | null }).connection ? [(next as unknown as { connection: FeishuConnection }).connection] : [])
      const nextDrafts = next.connectionDrafts ?? ((next as unknown as { connectionDraft?: import('../api/client').FeishuConnectionDraft | null }).connectionDraft ? [(next as unknown as { connectionDraft: import('../api/client').FeishuConnectionDraft }).connectionDraft] : [])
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
    } catch (cause) { if (sequence === loadSequenceRef.current) setError(message(cause)) } finally { if (sequence === loadSequenceRef.current) setLoading(false) }
  }, [isPlatformAdmin, selectedConnectionId])
  useEffect(() => { void load() }, [load])
  const enabledConnectionIds = status?.connections.filter((entry) => entry.enabled).map((entry) => entry.id).join('|') ?? ''
  useEffect(() => {
    const connections = status?.connections.filter((entry) => entry.enabled) ?? []
    if (!connections.length) { setAccountWidgetTypes({}); return }
    let cancelled = false
    void Promise.all(connections.map(async (entry) => {
      try { return [entry.id, (await fetchFeishuOptions(entry.id)).accountWidgetType] as const }
      catch { return [entry.id, ''] as const }
    })).then((entries) => { if (!cancelled) setAccountWidgetTypes(Object.fromEntries(entries)) })
    return () => { cancelled = true }
  }, [enabledConnectionIds, status?.connections])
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
  async function subscribeEvents() { if (!selectedConnectionId) return; setSaving(true); setError(''); setNotice(''); try { const result = await subscribeFeishuApprovalEvents(selectedConnectionId); setNotice(`已订阅审批 ${result.approvalCode} 的状态事件。Expenses 将同步审批状态，并可从测试审批学习原生收款账户。`) } catch (cause) { setError(message(cause)) } finally { setSaving(false) } }
  async function readDefinition() {
    setSaving(true); setError(''); setNotice('')
    try {
      if (!await persistDraft()) return
      const result = await readFeishuDefinition(selectedConnectionId)
      const nextDraft = { ...draftRef.current, approvalName: result.definitionName, fields: result.fields, categoryOptions: { ...draftRef.current.categoryOptions, ...result.categoryOptions } }
      draftRef.current = nextDraft; setDraft(nextDraft); setReimbursementTypeOptions(result.categoryChoices)
      const companyNotice = result.fields.company ? `“所属公司”已绑定当前主体流程，并会在每次提交前动态读取 ${result.companyChoices?.length ?? 0} 个选项。` : ''
      setNotice(result.accountWidgetType === 'account'
        ? `已读取审批定义“${result.definitionName || result.approvalCode}”并填充控件 ID。${companyNotice}请先在飞书手工提交一笔测试审批，以同步原生收款账户；之后 Expenses 会自动填写并发起。`
        : ['textarea', 'input'].includes(result.accountWidgetType)
          ? `已读取审批定义“${result.definitionName || result.approvalCode}”并识别“报销款收款账户”文本控件。${companyNotice}每位用户需在报销工作台右上角维护本人的收款信息。`
          : `已读取审批定义“${result.definitionName || result.approvalCode}”，自动填充审批控件 ID。${companyNotice}请检查分类映射后保存。`)
    } catch (cause) { setError(message(cause)) } finally { setSaving(false) }
  }
  async function makeDefaultConnection(connectionId: string) {
    setSaving(true); setError(''); setNotice('')
    try {
      await saveDefaultFeishuConnection(connectionId)
      setStatus((current) => current ? { ...current, defaultConnectionId: connectionId, defaultConnectionResolution: 'saved' } : current)
      setNotice(`已将“${statusConnections.find((entry) => entry.id === connectionId)?.name || '当前飞书'}”设为默认提交主体。`)
    } catch (cause) { setError(message(cause)) } finally { setSaving(false) }
  }
  async function syncNativeAccount(connectionId: string, connectionName: string) {
    const serialId = approvalSerialIds[connectionId]?.trim() ?? ''
    setSaving(true); setError(''); setNotice('')
    try {
      const result = await syncFeishuNativeAccount(connectionId, serialId)
      setStatus((current) => {
        if (!current) return current
        const next = { ...current, identities: current.identities.map((entry) => entry.connectionId === connectionId ? result.identity : entry) }
        statusRef.current = next
        return next
      })
      setApprovalSerialIds((current) => ({ ...current, [connectionId]: '' }))
      setNotice(result.alreadyConfigured
        ? `“${connectionName}”的收款账户此前已经同步，无需重复操作。`
        : `已从审批 ${result.serialId} 同步“${connectionName}”的收款账户。`)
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
  const statusConnections = status?.connections ?? ((status as unknown as { connection?: FeishuConnection | null } | null)?.connection ? [(status as unknown as { connection: FeishuConnection }).connection] : [])
  const statusIdentities = status?.identities ?? ((status as unknown as { identity?: import('../api/client').FeishuIdentity | null } | null)?.identity ? [(status as unknown as { identity: import('../api/client').FeishuIdentity }).identity] : [])
  const statusDrafts = status?.connectionDrafts ?? ((status as unknown as { connectionDraft?: import('../api/client').FeishuConnectionDraft | null } | null)?.connectionDraft ? [(status as unknown as { connectionDraft: import('../api/client').FeishuConnectionDraft }).connectionDraft] : [])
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

  if (loading) return <LoadingState message="正在读取飞书集成配置..." />
  return <div className="feishu-integration">
    {error ? <ErrorState message={error} action={<Button onClick={() => setError('')}>关闭</Button>} /> : null}
    {notice ? <SuccessState message={notice} /> : null}
    <Panel title="我的飞书" hint="每个飞书主体分别匹配对应账号；Expenses 统一整理发票，并提交到该主体的审批流程">
      {!identityConnections.length ? <EmptyState message="暂无可用的飞书主体，请联系管理员。" /> : <div className="feishu-subject-grid">{identityConnections.map((subject) => {
        const subjectIdentity = statusIdentities.find((entry) => entry.connectionId === subject.id)
        const isDefault = status?.defaultConnectionId === subject.id
        return <article className={`feishu-subject-card${isDefault ? ' is-default' : ''}`} key={subject.id}>
          <div className="feishu-subject-card__body">
            <div className="feishu-subject-card__header"><span className="feishu-subject-card__icon"><Building2 size={18} /></span><div><strong>{subject.name}</strong><span><Workflow size={13} />审批流程：{subject.approvalName || '尚未读取'}</span></div>{isDefault ? <span className="feishu-status-chip feishu-status-chip--success">默认提交</span> : null}</div>
            <div className="feishu-subject-card__account"><span className={subjectIdentity ? 'feishu-status-chip feishu-status-chip--success' : 'feishu-status-chip'}>{subjectIdentity ? '已匹配' : '未匹配'}</span><div><strong>{subjectIdentity ? `对应飞书账号：${subjectIdentity.feishuUserName || '已匹配账号'}` : '尚未匹配飞书账号'}</strong><span>{subjectIdentity?.adminManaged ? '该账号匹配由管理员统一配置。' : `绑定当前 Trada 账号在“${subject.name}”中的飞书账号。`}</span></div></div>
            {subjectIdentity && accountWidgetTypes[subject.id] === 'account' ? <div className="feishu-subject-card__native-account">
              <div><strong>{subjectIdentity.nativeAccountConfigured ? '收款账户已同步' : '收款账户尚未同步'}</strong><span>{subjectIdentity.nativeAccountConfigured ? '提交到该主体时会自动填写。' : '填写本人在该主体中一笔已通过的费用报销审批编号。'}</span></div>
              {subjectIdentity.nativeAccountConfigured ? null : <div className="feishu-subject-card__native-account-sync"><Field id={`feishu-native-account-serial-${subject.id}`} label={`${subject.name}已有飞书审批编号`} value={approvalSerialIds[subject.id] ?? ''} onChange={(value) => setApprovalSerialIds((current) => ({ ...current, [subject.id]: value }))} /><Button aria-label={`同步${subject.name}收款账户`} disabled={saving || !/^\d{6,32}$/.test(approvalSerialIds[subject.id]?.trim() ?? '')} onClick={() => void syncNativeAccount(subject.id, subject.name)}>同步收款账户</Button></div>}
            </div> : null}
          </div>
          <div className="feishu-subject-card__actions">{subjectIdentity?.adminManaged ? <span>如需调整请联系管理员</span> : <Button icon={<Link2 size={15} />} onClick={() => window.location.assign(feishuAuthorizeUrl(subject.id))}>{subjectIdentity ? '重新匹配账号' : '匹配飞书账号'}</Button>}{subjectIdentity && !isDefault ? <Button disabled={saving} onClick={() => void makeDefaultConnection(subject.id)}>设为默认提交主体</Button> : null}</div>
        </article>
      })}</div>}
    </Panel>
    {isPlatformAdmin ? <CollapsiblePanel title="飞书集成" hint="多个飞书主体的凭据、审批流程与字段映射" titleHint="管理员配置，默认折叠；普通使用只需在上方“我的飞书”查看各主体并匹配对应账号">
      <section className="feishu-connections" aria-labelledby="feishu-connections-heading">
        <div className="feishu-connections__heading">
          <div><h3 id="feishu-connections-heading">飞书主体配置</h3><p>Expenses 可连接多个飞书主体；每个主体独立保存应用凭据、审批流程和账号绑定。</p></div>
          <Button icon={<Plus size={15} />} variant="primary" onClick={() => void createConnection()}>新增飞书主体</Button>
        </div>
        {connectionRows.length ? <div className="table-wrap table-viewport"><table>
          <thead><tr><th>飞书主体</th><th>审批流程</th><th>App ID</th><th>状态</th><th>更新时间</th><th>操作</th></tr></thead>
          <tbody>{connectionRows.map((entry) => <tr className={entry.id === selectedConnectionId ? 'is-selected' : undefined} key={entry.id}>
            <td><strong>{entry.name || '未命名飞书主体'}</strong>{'unsaved' in entry && entry.unsaved ? <small>{entry.updatedAt ? '已保存草稿，未正式启用' : '未正式保存'}</small> : null}</td>
            <td>{entry.approvalName || <span className="feishu-muted">尚未读取</span>}</td>
            <td><code>{entry.appId || '未填写'}</code></td>
            <td>{'unsaved' in entry && entry.unsaved ? <span className="feishu-status-chip">草稿</span> : <span className={entry.enabled ? 'feishu-status-chip feishu-status-chip--success' : 'feishu-status-chip'}>{entry.enabled ? '已启用' : '已停用'}</span>}</td>
            <td>{entry.updatedAt ? new Date(entry.updatedAt).toLocaleString('zh-CN') : '-'}</td>
            <td><div className="feishu-connections__actions"><Button icon={<Eye size={14} />} onClick={() => void selectConnection(entry.id)}>查看配置</Button>{'unsaved' in entry && entry.unsaved && entry.updatedAt ? <Button icon={<Trash2 size={14} />} variant="danger" onClick={() => void deleteDraft(entry.id, entry.name)}>删除草稿</Button> : null}{'unsaved' in entry && entry.unsaved ? null : <Button icon={<UsersRound size={14} />} onClick={() => onOpenIdentityMappings?.(entry.id)}>账号绑定管理</Button>}</div></td>
          </tr>)}</tbody>
        </table></div> : <EmptyState message="还没有飞书主体。点击“新增飞书主体”开始配置。" />}
      </section>
      {selectedSummary ? <section className={`feishu-config-workspace${isEditingConnection ? ' is-editing' : ''}`} aria-labelledby="feishu-config-workspace-heading">
        <header className="feishu-config-workspace__header">
          <div><span>当前配置</span><h3 id="feishu-config-workspace-heading">{draft.name || selectedSummary.name || '新飞书主体'}</h3><p>{isEditingConnection ? '编辑期间会自动保存管理员草稿；只有点击“保存加密配置”才会正式启用更改。' : '配置默认锁定，避免误改凭据和审批映射。'}</p></div>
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
                <NativeSelectField id="feishu-enabled" label="连接状态" options={[{ value: 'enabled', label: '启用' }, { value: 'disabled', label: '停用' }]} value={draft.enabled ? 'enabled' : 'disabled'} onChange={(value) => setDraft((current) => ({ ...current, enabled: value === 'enabled' }))} />
                <NativeSelectField id="feishu-submit-mode" label="提交模式" options={[{ value: 'review', label: '提交前确认' }, { value: 'automatic', label: '自动提交（无关联审批时不再确认）' }]} value={draft.submitMode} onChange={(value) => setDraft((current) => ({ ...current, submitMode: value as 'review' | 'automatic' }))} />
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
            <div className="feishu-config-section__heading"><span>3</span><div><h3 id="feishu-categories-heading">报销类型映射</h3><p>将 Expenses 分类对应到飞书审批模板中的报销类型选项。</p></div></div>
            <div className="feishu-config-section__content"><FormGrid variant="default">{categories.map((category) => reimbursementTypeOptions.length ? <NativeSelectField id={`feishu-category-${category}`} key={category} label={category} options={[{ value: '', label: '请选择飞书报销类型' }, ...reimbursementTypeOptions]} value={draft.categoryOptions[category] ?? ''} onChange={(value) => setDraft((current) => ({ ...current, categoryOptions: { ...current.categoryOptions, [category]: value } }))} /> : <Field id={`feishu-category-${category}`} key={category} label={`${category}选项 ID（首次连接）`} value={draft.categoryOptions[category] ?? ''} onChange={(value) => setDraft((current) => ({ ...current, categoryOptions: { ...current.categoryOptions, [category]: value } }))} />)}</FormGrid></div>
          </section>
          <div className="feishu-actions"><div><Button disabled={saving} icon={<Search size={15} />} onClick={() => void readDefinition()}>读取审批定义</Button><Button disabled={saving || !connection} icon={<ShieldCheck size={15} />} onClick={() => void verify()}>校验审批定义</Button><Button disabled={saving || !connection || !verificationTokenConfigured} icon={<ShieldCheck size={15} />} onClick={() => void subscribeEvents()}>订阅审批事件</Button><a href="https://open.feishu.cn/app" rel="noreferrer" target="_blank"><ExternalLink size={14} />打开飞书开放平台</a></div><Button disabled={saving} icon={<Save size={15} />} variant="primary" onClick={() => void saveConnection()}>保存加密配置</Button></div>
        </div> : null}
      </section> : null}
      {confirmDialog}
    </CollapsiblePanel> : null}
  </div>
}

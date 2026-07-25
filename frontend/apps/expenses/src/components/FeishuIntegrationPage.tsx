import { useCallback, useEffect, useRef, useState } from 'react'
import { ExternalLink, KeyRound, Link2, Pencil, Plus, Save, Search, ShieldCheck, UsersRound, X } from 'lucide-react'
import { Button } from '@trada/ui/controls'
import { Field, FormGrid, NativeSelectField } from '@trada/ui/form'
import { Panel } from '@trada/ui/surfaces'
import { EmptyState, ErrorState, LoadingState, SuccessState } from '@trada/ui/states'

import { feishuAuthorizeUrl, fetchFeishuOptions, fetchFeishuStatus, readFeishuDefinition, saveFeishuAccountOption, saveFeishuConnection, saveFeishuConnectionDraft, subscribeFeishuApprovalEvents, syncFeishuNativeAccount, verifyFeishuConnection, type FeishuConnection, type FeishuFieldMapping, type FeishuStatus } from '../api/client'

const emptyFields: FeishuFieldMapping = { reason: '', details: '', detailType: '', detailContent: '', detailDate: '', detailAmount: '', account: '', attachments: '' }
function newConnectionId(): string { return `feishu-${globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`}` }
const emptyDraft = (id = newConnectionId()) => ({ id, name: '费用报销', appId: '', appSecret: '', verificationToken: '', tenantKey: '', approvalCode: '', approvalDefinitionId: '', oauthRedirectUrl: `${window.location.origin}/trada/expenses/api/feishu/oauth/callback`, enabled: true, submitMode: 'review' as 'review' | 'automatic', fields: emptyFields, categoryOptions: {} as Record<string, string> })
const MASKED_APP_SECRET = '••••••••••••'
function message(error: unknown) { return error instanceof Error ? error.message : '操作失败' }
function draftSignature(value: ReturnType<typeof emptyDraft>) { return JSON.stringify(value) }

export function FeishuIntegrationPage({ categories, isPlatformAdmin, onOpenIdentityMappings }: { categories: string[]; isPlatformAdmin: boolean; onOpenIdentityMappings?: (connectionId: string) => void }) {
  const [status, setStatus] = useState<FeishuStatus | null>(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [accountOptionId, setAccountOptionId] = useState('')
  const [approvalSerialId, setApprovalSerialId] = useState('')
  const [accountOptions, setAccountOptions] = useState<Array<{ value: string; label: string }>>([])
  const [accountWidgetType, setAccountWidgetType] = useState('')
  const [reimbursementTypeOptions, setReimbursementTypeOptions] = useState<Array<{ value: string; label: string }>>([])
  const [draft, setDraft] = useState(emptyDraft)
  const [selectedConnectionId, setSelectedConnectionId] = useState('')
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
    setLoading(true); setError('')
    try {
      const next = await fetchFeishuStatus(); if (sequence !== loadSequenceRef.current) return; setStatus(next)
      const nextConnections = next.connections ?? ((next as unknown as { connection?: FeishuConnection | null }).connection ? [(next as unknown as { connection: FeishuConnection }).connection] : [])
      const nextIdentities = next.identities ?? ((next as unknown as { identity?: import('../api/client').FeishuIdentity | null }).identity ? [(next as unknown as { identity: import('../api/client').FeishuIdentity }).identity] : [])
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
      const identity = nextIdentities.find((entry) => entry.connectionId === selectedId)
      setAccountOptionId(identity?.accountOptionId ?? '')
      if (isPlatformAdmin && !selectedEphemeralDraft) {
        const preserveDirtyDraft = loadedConnectionIdRef.current === selectedId
          && draftSignature(draftRef.current) !== lastSavedDraftSignatureRef.current
        if (!preserveDirtyDraft) {
          const source = nextDrafts.find((entry) => entry.id === selectedId) ?? (connection?.fields ? connection : null)
          const restored = source ? { id: source.id ?? (selectedId || newConnectionId()), name: source.name, appId: source.appId ?? '', appSecret: '', verificationToken: '', tenantKey: source.tenantKey ?? '', approvalCode: source.approvalCode ?? '', approvalDefinitionId: source.approvalDefinitionId ?? '', oauthRedirectUrl: source.oauthRedirectUrl ?? '', enabled: source.enabled, submitMode: source.submitMode, fields: source.fields ?? emptyFields, categoryOptions: source.categoryOptions ?? {} } : emptyDraft(selectedId || undefined)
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
      setAccountOptions(options.accountOptions); setAccountWidgetType(options.accountWidgetType); setReimbursementTypeOptions(options.categoryOptions)
    } catch (cause) { if (sequence === loadSequenceRef.current) setError(message(cause)) } finally { if (sequence === loadSequenceRef.current) setLoading(false) }
  }, [isPlatformAdmin, selectedConnectionId])
  useEffect(() => { void load() }, [load])
  useEffect(() => {
    if (!isPlatformAdmin || !initializedRef.current || draftSignature(draft) === lastSavedDraftSignatureRef.current) return
    const timer = window.setTimeout(() => { void persistDraft() }, 750)
    return () => window.clearTimeout(timer)
  }, [draft, isPlatformAdmin, persistDraft])
  useEffect(() => {
    if (!isPlatformAdmin) return
    const timer = window.setInterval(() => { void persistDraft() }, 10_000)
    const flush = () => { void persistDraft() }
    window.addEventListener('pagehide', flush)
    return () => { window.clearInterval(timer); window.removeEventListener('pagehide', flush); flush() }
  }, [isPlatformAdmin, persistDraft])
  async function selectConnection(connectionId: string) {
    if (connectionId === selectedConnectionId) return
    if (isPlatformAdmin && !await persistDraft()) return
    setSelectedConnectionId(connectionId)
  }
  async function createConnection() {
    if (isPlatformAdmin && !await persistDraft()) return
    const id = newConnectionId()
    initializedRef.current = true
    setSelectedConnectionId(id)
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
      setNotice(`飞书集成“${draftRef.current.name}”已加密保存。请继续执行“校验审批定义”。`); await load()
    } catch (cause) { setError(message(cause)) } finally { formalSaveInFlightRef.current = false; setSaving(false) }
  }
  async function verify() { if (!selectedConnectionId) return; setSaving(true); setError(''); setNotice(''); try { const result = await verifyFeishuConnection(selectedConnectionId); setNotice(`校验通过：${result.definitionName || result.approvalCode}，已确认 ${result.checkedFields} 个控件 ID。`) } catch (cause) { setError(message(cause)) } finally { setSaving(false) } }
  async function subscribeEvents() { if (!selectedConnectionId) return; setSaving(true); setError(''); setNotice(''); try { const result = await subscribeFeishuApprovalEvents(selectedConnectionId); setNotice(`已订阅审批 ${result.approvalCode} 的状态事件。Expenses 将同步审批状态，并可从测试审批学习原生收款账户。`) } catch (cause) { setError(message(cause)) } finally { setSaving(false) } }
  async function readDefinition() {
    setSaving(true); setError(''); setNotice('')
    try {
      if (!await persistDraft()) return
      const result = await readFeishuDefinition(selectedConnectionId)
      const nextDraft = { ...draftRef.current, fields: result.fields, categoryOptions: { ...draftRef.current.categoryOptions, ...result.categoryOptions } }
      draftRef.current = nextDraft; setDraft(nextDraft); setReimbursementTypeOptions(result.categoryChoices); setAccountOptions(result.accountChoices); setAccountWidgetType(result.accountWidgetType)
      setNotice(result.accountWidgetType === 'account'
        ? `已读取审批定义“${result.definitionName || result.approvalCode}”并填充控件 ID。请先在飞书手工提交一笔测试审批，以同步原生收款账户；之后 Expenses 会自动填写并发起。`
        : ['textarea', 'input'].includes(result.accountWidgetType)
          ? `已读取审批定义“${result.definitionName || result.approvalCode}”并识别“报销款收款账户”文本控件。每位用户需在报销工作台右上角维护本人的收款信息。`
        : `已读取审批定义“${result.definitionName || result.approvalCode}”，自动填充 ${Object.keys(result.fields).length} 个控件 ID。请检查分类映射后保存。`)
    } catch (cause) { setError(message(cause)) } finally { setSaving(false) }
  }
  async function saveAccount() { if (!selectedConnectionId) return; setSaving(true); setError(''); setNotice(''); try { await saveFeishuAccountOption(selectedConnectionId, accountOptionId); setNotice('收款账户选项已保存。'); await load() } catch (cause) { setError(message(cause)) } finally { setSaving(false) } }
  async function syncNativeAccount() { if (!selectedConnectionId) return; setSaving(true); setError(''); setNotice(''); try { const result = await syncFeishuNativeAccount(selectedConnectionId, approvalSerialId.trim()); setNotice(result.alreadyConfigured ? '当前用户的收款账户已由此前审批同步，无需重复操作。' : `已从审批 ${result.serialId} 同步当前用户的收款账户。`); setApprovalSerialId(''); await load() } catch (cause) { setError(message(cause)) } finally { setSaving(false) } }
  const statusConnections = status?.connections ?? ((status as unknown as { connection?: FeishuConnection | null } | null)?.connection ? [(status as unknown as { connection: FeishuConnection }).connection] : [])
  const statusIdentities = status?.identities ?? ((status as unknown as { identity?: import('../api/client').FeishuIdentity | null } | null)?.identity ? [(status as unknown as { identity: import('../api/client').FeishuIdentity }).identity] : [])
  const statusDrafts = status?.connectionDrafts ?? ((status as unknown as { connectionDraft?: import('../api/client').FeishuConnectionDraft | null } | null)?.connectionDraft ? [(status as unknown as { connectionDraft: import('../api/client').FeishuConnectionDraft }).connectionDraft] : [])
  const draftOnlyConnections = statusDrafts.filter((entry): entry is typeof entry & { id: string } => Boolean(entry.id) && !statusConnections.some((connection) => connection.id === entry.id))
    .map((entry) => ({ ...entry, unsaved: true as const }))
  const persistedConnectionOptions = [...statusConnections, ...draftOnlyConnections.map((entry) => ({ id: entry.id, name: `${entry.name || '未命名飞书集成'}（草稿）`, enabled: entry.enabled, submitMode: entry.submitMode }))]
  const adminConnectionOptions = persistedConnectionOptions.some((entry) => entry.id === selectedConnectionId) || !selectedConnectionId
    ? persistedConnectionOptions
    : [...persistedConnectionOptions, { id: selectedConnectionId, name: `${draft.name || '新飞书连接'}（未保存）`, enabled: false, submitMode: 'review' as const }]
  const unsavedConnection = selectedConnectionId && !persistedConnectionOptions.some((entry) => entry.id === selectedConnectionId)
    ? { id: selectedConnectionId, name: draft.name || '未命名飞书集成', appId: draft.appId, approvalCode: draft.approvalCode, enabled: draft.enabled, updatedAt: '', unsaved: true }
    : null
  const connectionRows = [...statusConnections, ...draftOnlyConnections, ...(unsavedConnection ? [unsavedConnection] : [])]
  const connection = statusConnections.find((entry) => entry.id === selectedConnectionId)
  const identity = statusIdentities.find((entry) => entry.connectionId === selectedConnectionId)
  const connectionDraft = statusDrafts.find((entry) => entry.id === selectedConnectionId)
  const appSecretConfigured = Boolean(connection?.hasAppSecret || connectionDraft?.appSecretConfigured)
  const verificationTokenConfigured = Boolean(connection?.hasVerificationToken || connectionDraft?.verificationTokenConfigured)
  const eventCallbackUrl = `${window.location.origin}/trada/expenses/api/integrations/feishu/events/${encodeURIComponent(selectedConnectionId)}`

  if (loading) return <LoadingState message="正在读取飞书集成配置..." />
  return <div className="feishu-integration">
    {error ? <ErrorState message={error} action={<Button onClick={() => setError('')}>关闭</Button>} /> : null}
    {notice ? <SuccessState message={notice} /> : null}
    <Panel title="我的飞书" hint="用于提交费用报销审批">
      {!connection ? <EmptyState message="暂无可用的报销流程，请联系管理员。" /> : <>{statusConnections.length > 1 ? <NativeSelectField id="feishu-identity-connection" label="报销流程" options={statusConnections.map((entry) => ({ value: entry.id, label: entry.name }))} value={selectedConnectionId} onChange={(connectionId) => void selectConnection(connectionId)} /> : <p className="feishu-identity__connection-name">报销流程：{connection.name}</p>}{!connection.enabled ? <EmptyState message="该报销流程已停用，请联系管理员。" /> : <div className="feishu-identity">
        <div className="feishu-identity__primary"><span className={identity ? 'feishu-status-chip feishu-status-chip--success' : 'feishu-status-chip'}>{identity ? '已绑定' : '未绑定'}</span><div><strong>{identity ? `飞书账号：${identity.feishuUserName || '已绑定账号'}` : '尚未绑定飞书账号'}</strong><span>{identity ? '提交报销时将使用此账号。' : '绑定后即可提交费用报销审批。'}</span></div></div>
        <div className="feishu-identity__management">{identity?.adminManaged ? <span>该审批身份由管理员统一配置，如需调整请联系管理员。</span> : <Button icon={<Link2 size={15} />} onClick={() => window.location.assign(feishuAuthorizeUrl(selectedConnectionId))}>{identity ? '重新绑定飞书' : '绑定飞书账号'}</Button>}</div>
        {identity && ['textarea', 'input'].includes(accountWidgetType)
          ? <div className="feishu-identity__account"><strong>报销款收款账户</strong><span>由每位用户在报销工作台右上角“收款账户设置”维护，提交时自动填入飞书文本框。</span></div>
          : identity && accountWidgetType === 'account'
          ? <div className="feishu-identity__account"><strong>收款账户</strong><span>{identity.nativeAccountConfigured ? '已从飞书测试审批同步；提交时将自动填写。' : '尚未同步。可填写本人已通过的费用报销审批编号，系统会校验申请人和流程后同步。'}</span>{identity.nativeAccountConfigured ? null : <div className="feishu-identity__account-sync"><Field id="feishu-native-account-serial" label="已有飞书审批编号" value={approvalSerialId} onChange={setApprovalSerialId} /><Button disabled={saving || !/^\d{6,32}$/.test(approvalSerialId.trim())} onClick={() => void syncNativeAccount()}>同步收款账户</Button></div>}</div>
          : identity && !identity.adminManaged ? <><NativeSelectField id="feishu-account-option" label="收款账户" options={[{ value: '', label: '请选择飞书收款账户' }, ...accountOptions]} value={accountOptionId} onChange={setAccountOptionId} /><Button disabled={!accountOptionId.trim() || saving} icon={<Save size={15} />} onClick={() => void saveAccount()}>保存收款账户</Button></> : null}
      </div>}</>}
    </Panel>
    {isPlatformAdmin ? <Panel title="飞书主体与集成设置" hint="每个飞书主体使用一条独立集成，分别保存应用凭据、审批模板、分类映射和用户匹配">
      <section className="feishu-connections" aria-labelledby="feishu-connections-heading">
        <div className="feishu-connections__heading">
          <div><h3 id="feishu-connections-heading">已有飞书集成</h3><p>先为每个飞书主体建立并命名一条集成，再进入对应集成维护设置和用户匹配。</p></div>
          <Button icon={<Plus size={15} />} variant="primary" onClick={() => void createConnection()}>新增飞书集成</Button>
        </div>
        {connectionRows.length ? <div className="table-wrap table-viewport"><table>
          <thead><tr><th>飞书主体 / 集成名称</th><th>App ID</th><th>Approval Code</th><th>状态</th><th>更新时间</th><th>操作</th></tr></thead>
          <tbody>{connectionRows.map((entry) => <tr className={entry.id === selectedConnectionId ? 'is-selected' : undefined} key={entry.id}>
            <td><strong>{entry.name}</strong>{'unsaved' in entry && entry.unsaved ? <small>{entry.updatedAt ? '已保存草稿，未正式启用' : '未正式保存'}</small> : null}</td>
            <td><code>{entry.appId || '未填写'}</code></td>
            <td><code>{entry.approvalCode || '未填写'}</code></td>
            <td><span className={entry.enabled ? 'feishu-status-chip feishu-status-chip--success' : 'feishu-status-chip'}>{entry.enabled ? '已启用' : '已停用'}</span></td>
            <td>{entry.updatedAt ? new Date(entry.updatedAt).toLocaleString('zh-CN') : '-'}</td>
            <td><div className="feishu-connections__actions"><Button icon={<Pencil size={14} />} onClick={() => void selectConnection(entry.id)}>编辑设置</Button>{'unsaved' in entry && entry.unsaved ? null : <Button icon={<UsersRound size={14} />} onClick={() => onOpenIdentityMappings?.(entry.id)}>用户匹配</Button>}</div></td>
          </tr>)}</tbody>
        </table></div> : <EmptyState message="还没有飞书集成。点击“新增飞书集成”开始配置第一个飞书主体。" />}
      </section>
      <div className="feishu-config-statuses"><NativeSelectField id="feishu-admin-connection" label="正在编辑的飞书集成" options={adminConnectionOptions.map((entry) => ({ value: entry.id, label: entry.name }))} value={selectedConnectionId} onChange={(connectionId) => void selectConnection(connectionId)} /><div className={`feishu-draft-status feishu-draft-status--${draftSaveState}`} role="status">{draftSaveState === 'restored' ? `已恢复未提交草稿（${new Date(draftSavedAt).toLocaleString('zh-CN')}）` : draftSaveState === 'saving' ? '正在自动保存草稿…' : draftSaveState === 'saved' ? `草稿已自动保存（${new Date(draftSavedAt).toLocaleString('zh-CN')}）` : draftSaveState === 'error' ? '草稿自动保存失败，请重试。' : '当前集成的修改会自动保存为草稿。'}</div>{status?.eventSync && (status.eventSync.pending > 0 || status.eventSync.failed > 0) ? <div className="feishu-draft-status" role="status">事件同步异常：待处理 {status.eventSync.pending} 条，已停止重试 {status.eventSync.failed} 条。</div> : null}</div>
      <section aria-labelledby="feishu-connection-heading" className="feishu-config-section">
      <div className="feishu-config-section__heading"><span>1</span><div><h3 id="feishu-connection-heading">主体名称与安全凭据</h3><p>名称用于区分飞书主体；App ID、密钥、Approval Code 和后续映射都只属于当前集成。</p></div></div>
      <FormGrid variant="default">
        <Field id="feishu-name" label="飞书主体 / 集成名称" value={draft.name} onChange={(value) => setDraft((current) => ({ ...current, name: value }))} />
        <Field id="feishu-app-id" label="App ID" value={draft.appId} onChange={(value) => setDraft((current) => ({ ...current, appId: value }))} />
        <div className="feishu-credential-field">{appSecretConfigured && !appSecretEditing ? <>
          <Field disabled id="feishu-app-secret" label="App Secret（已加密保存）" readOnly value={MASKED_APP_SECRET} onChange={() => undefined} />
          <Button icon={<KeyRound size={15} />} onClick={() => setAppSecretEditing(true)}>重新填写 App Secret</Button>
        </> : <>
          <Field autoComplete="new-password" id="feishu-app-secret" label={appSecretConfigured ? '新 App Secret' : 'App Secret'} type="password" value={draft.appSecret} onChange={(value) => setDraft((current) => ({ ...current, appSecret: value }))} />
          {appSecretConfigured ? <Button icon={<X size={15} />} onClick={() => { setDraft((current) => ({ ...current, appSecret: '' })); setAppSecretEditing(false) }}>取消更换</Button> : null}
        </>}</div>
        <Field id="feishu-approval" label="Approval Code" value={draft.approvalCode} onChange={(value) => setDraft((current) => ({ ...current, approvalCode: value }))} />
        <NativeSelectField id="feishu-enabled" label="连接状态" options={[{ value: 'enabled', label: '启用' }, { value: 'disabled', label: '停用' }]} value={draft.enabled ? 'enabled' : 'disabled'} onChange={(value) => setDraft((current) => ({ ...current, enabled: value === 'enabled' }))} />
        <NativeSelectField id="feishu-submit-mode" label="提交模式" options={[{ value: 'review', label: '提交前确认' }, { value: 'automatic', label: '自动提交（无关联审批时不再确认）' }]} value={draft.submitMode} onChange={(value) => setDraft((current) => ({ ...current, submitMode: value as 'review' | 'automatic' }))} />
      </FormGrid>
      <details className="feishu-config-details">
        <summary>高级配置</summary>
        <FormGrid variant="default">
          <div className="feishu-credential-field">{verificationTokenConfigured && !verificationTokenEditing ? <>
            <Field disabled id="feishu-verification-token" label="Verification Token（已加密保存）" readOnly value={MASKED_APP_SECRET} onChange={() => undefined} />
            <Button icon={<KeyRound size={15} />} onClick={() => setVerificationTokenEditing(true)}>重新填写 Verification Token</Button>
          </> : <>
            <Field autoComplete="new-password" id="feishu-verification-token" label={verificationTokenConfigured ? '新 Verification Token' : 'Verification Token'} type="password" value={draft.verificationToken} onChange={(value) => setDraft((current) => ({ ...current, verificationToken: value }))} />
            {verificationTokenConfigured ? <Button icon={<X size={15} />} onClick={() => { setDraft((current) => ({ ...current, verificationToken: '' })); setVerificationTokenEditing(false) }}>取消更换 Verification Token</Button> : null}
          </>}</div>
          <Field id="feishu-tenant" label="Tenant Key（可选）" value={draft.tenantKey} onChange={(value) => setDraft((current) => ({ ...current, tenantKey: value }))} />
          <Field id="feishu-callback" label="OAuth 回调地址" value={draft.oauthRedirectUrl} onChange={(value) => setDraft((current) => ({ ...current, oauthRedirectUrl: value }))} />
          <Field id="feishu-event-callback" label="事件回调地址" readOnly value={eventCallbackUrl} onChange={() => undefined} />
        </FormGrid>
      </details></section>
      <section aria-labelledby="feishu-fields-heading" className="feishu-config-section">
      <div className="feishu-config-section__heading"><span>2</span><div><h3 id="feishu-fields-heading">审批控件映射</h3><p>审批模板字段变更时再检查。</p></div></div>
      <details className="feishu-config-details">
        <summary>显示审批控件 ID</summary>
        <FormGrid variant="default">
          {([['reason', '报销事由'], ['details', '费用明细'], ['detailType', '明细 / 报销类型'], ['detailContent', '明细 / 内容'], ['detailDate', '明细 / 日期'], ['detailAmount', '明细 / 金额'], ['account', '报销款收款账户'], ['attachments', '附件']] as Array<[keyof FeishuFieldMapping, string]>).map(([key, label]) => <Field id={`feishu-field-${key}`} key={key} label={`${label}控件 ID`} value={draft.fields[key]} onChange={(value) => field(key, value)} />)}
        </FormGrid>
      </details></section>
      <section aria-labelledby="feishu-categories-heading" className="feishu-config-section">
      <div className="feishu-config-section__heading"><span>3</span><div><h3 id="feishu-categories-heading">报销类型映射</h3><p>将 Expenses 分类对应到飞书审批模板中的报销类型选项。</p></div></div>
      <FormGrid variant="default">{categories.map((category) => reimbursementTypeOptions.length ? <NativeSelectField id={`feishu-category-${category}`} key={category} label={category} options={[{ value: '', label: '请选择飞书报销类型' }, ...reimbursementTypeOptions]} value={draft.categoryOptions[category] ?? ''} onChange={(value) => setDraft((current) => ({ ...current, categoryOptions: { ...current.categoryOptions, [category]: value } }))} /> : <Field id={`feishu-category-${category}`} key={category} label={`${category}选项 ID（首次连接）`} value={draft.categoryOptions[category] ?? ''} onChange={(value) => setDraft((current) => ({ ...current, categoryOptions: { ...current.categoryOptions, [category]: value } }))} />)}</FormGrid>
      </section>
      <div className="feishu-actions"><div><Button disabled={saving} icon={<Search size={15} />} onClick={() => void readDefinition()}>读取审批定义</Button><Button disabled={saving || !connection} icon={<ShieldCheck size={15} />} onClick={() => void verify()}>校验审批定义</Button><Button disabled={saving || !connection || !verificationTokenConfigured} icon={<ShieldCheck size={15} />} onClick={() => void subscribeEvents()}>订阅审批事件</Button><a href="https://open.feishu.cn/app" rel="noreferrer" target="_blank"><ExternalLink size={14} />打开飞书开放平台</a></div><Button disabled={saving} icon={<Save size={15} />} variant="primary" onClick={() => void saveConnection()}>保存加密配置</Button></div>
    </Panel> : null}
  </div>
}

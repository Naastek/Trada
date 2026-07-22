import { useCallback, useEffect, useRef, useState } from 'react'
import { ExternalLink, KeyRound, Link2, Save, Search, ShieldCheck, X } from 'lucide-react'
import { Button } from '@trada/ui/controls'
import { Field, FormGrid, NativeSelectField } from '@trada/ui/form'
import { Panel } from '@trada/ui/surfaces'
import { EmptyState, ErrorState, LoadingState, SuccessState } from '@trada/ui/states'

import { feishuAuthorizeUrl, fetchFeishuOptions, fetchFeishuStatus, readFeishuDefinition, saveFeishuAccountOption, saveFeishuConnection, saveFeishuConnectionDraft, subscribeFeishuApprovalEvents, verifyFeishuConnection, type FeishuFieldMapping, type FeishuStatus } from '../api/client'

const emptyFields: FeishuFieldMapping = { reason: '', details: '', detailType: '', detailContent: '', detailDate: '', detailAmount: '', account: '', attachments: '' }
const emptyDraft = () => ({ name: '费用报销', appId: '', appSecret: '', verificationToken: '', tenantKey: '', approvalCode: '', approvalDefinitionId: '', oauthRedirectUrl: `${window.location.origin}/trada/expenses/api/feishu/oauth/callback`, enabled: true, submitMode: 'review' as 'review' | 'automatic', fields: emptyFields, categoryOptions: {} as Record<string, string> })
const MASKED_APP_SECRET = '••••••••••••'
function message(error: unknown) { return error instanceof Error ? error.message : '操作失败' }
function draftSignature(value: ReturnType<typeof emptyDraft>) { return JSON.stringify(value) }

export function FeishuIntegrationPage({ categories, isPlatformAdmin }: { categories: string[]; isPlatformAdmin: boolean }) {
  const [status, setStatus] = useState<FeishuStatus | null>(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [accountOptionId, setAccountOptionId] = useState('')
  const [accountOptions, setAccountOptions] = useState<Array<{ value: string; label: string }>>([])
  const [accountWidgetType, setAccountWidgetType] = useState('')
  const [reimbursementTypeOptions, setReimbursementTypeOptions] = useState<Array<{ value: string; label: string }>>([])
  const [draft, setDraft] = useState(emptyDraft)
  const [appSecretEditing, setAppSecretEditing] = useState(false)
  const [verificationTokenEditing, setVerificationTokenEditing] = useState(false)
  const [draftSaveState, setDraftSaveState] = useState<'idle' | 'restored' | 'saving' | 'saved' | 'error'>('idle')
  const [draftSavedAt, setDraftSavedAt] = useState('')
  const draftRef = useRef(draft)
  const initializedRef = useRef(false)
  const lastSavedDraftSignatureRef = useRef('')
  const draftSaveInFlightRef = useRef<Promise<boolean> | null>(null)
  const formalSaveInFlightRef = useRef(false)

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
    setLoading(true); setError('')
    try {
      const next = await fetchFeishuStatus(); setStatus(next); setAccountOptionId(next.identity?.accountOptionId ?? '')
      const connection = next.connection
      if (isPlatformAdmin) {
        const source = next.connectionDraft ?? (connection?.fields ? connection : null)
        const restored = source ? { name: source.name, appId: source.appId ?? '', appSecret: '', verificationToken: '', tenantKey: source.tenantKey ?? '', approvalCode: source.approvalCode ?? '', approvalDefinitionId: source.approvalDefinitionId ?? '', oauthRedirectUrl: source.oauthRedirectUrl ?? '', enabled: source.enabled, submitMode: source.submitMode, fields: source.fields ?? emptyFields, categoryOptions: source.categoryOptions ?? {} } : emptyDraft()
        setDraft(restored); draftRef.current = restored; lastSavedDraftSignatureRef.current = draftSignature(restored)
        setAppSecretEditing(false)
        setVerificationTokenEditing(false)
        setDraftSavedAt(next.connectionDraft?.updatedAt ?? ''); setDraftSaveState(next.connectionDraft ? 'restored' : 'idle'); initializedRef.current = true
      }
      const options = connection?.enabled ? await fetchFeishuOptions() : { accountOptions: [], accountWidgetType: '', categoryOptions: [] }
      setAccountOptions(options.accountOptions); setAccountWidgetType(options.accountWidgetType); setReimbursementTypeOptions(options.categoryOptions)
    } catch (cause) { setError(message(cause)) } finally { setLoading(false) }
  }, [isPlatformAdmin])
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
  function field(key: keyof FeishuFieldMapping, value: string) { setDraft((current) => ({ ...current, fields: { ...current.fields, [key]: value } })) }
  async function saveConnection() {
    formalSaveInFlightRef.current = true; setSaving(true); setError(''); setNotice('')
    try {
      const approvalDefinitionId = draftRef.current.approvalDefinitionId.trim()
      if (draftRef.current.enabled && !approvalDefinitionId) { setError('请填写审批定义 ID（飞书发起页）'); return }
      if (draftRef.current.enabled && !/^\d+$/.test(approvalDefinitionId)) { setError('审批定义 ID 应为飞书审批管理后台 URL 中的纯数字 ID'); return }
      if (draftSaveInFlightRef.current && !await draftSaveInFlightRef.current) return
      await saveFeishuConnection(draftRef.current)
      lastSavedDraftSignatureRef.current = draftSignature(draftRef.current); setDraftSaveState('idle'); setDraftSavedAt('')
      setNotice('飞书连接已加密保存。请继续执行“校验审批定义”。'); await load()
    } catch (cause) { setError(message(cause)) } finally { formalSaveInFlightRef.current = false; setSaving(false) }
  }
  async function verify() { setSaving(true); setError(''); setNotice(''); try { const result = await verifyFeishuConnection(); setNotice(`校验通过：${result.definitionName || result.approvalCode}，已确认 ${result.checkedFields} 个控件 ID。`) } catch (cause) { setError(message(cause)) } finally { setSaving(false) } }
  async function subscribeEvents() { setSaving(true); setError(''); setNotice(''); try { const result = await subscribeFeishuApprovalEvents(); setNotice(`已订阅审批 ${result.approvalCode} 的状态事件。Expenses 将用回调关联从官方飞书页面提交的审批。`) } catch (cause) { setError(message(cause)) } finally { setSaving(false) } }
  async function readDefinition() {
    setSaving(true); setError(''); setNotice('')
    try {
      if (!await persistDraft()) return
      const result = await readFeishuDefinition()
      const nextDraft = { ...draftRef.current, fields: result.fields, categoryOptions: { ...draftRef.current.categoryOptions, ...result.categoryOptions } }
      draftRef.current = nextDraft; setDraft(nextDraft); setReimbursementTypeOptions(result.categoryChoices); setAccountOptions(result.accountChoices); setAccountWidgetType(result.accountWidgetType)
      setNotice(result.accountWidgetType === 'account'
        ? `已读取审批定义“${result.definitionName || result.approvalCode}”并填充控件 ID。原生收款账户将在飞书官方审批页面中由飞书展示和处理；审批定义 ID 仍需从审批后台编辑页 URL 填写。`
        : `已读取审批定义“${result.definitionName || result.approvalCode}”，自动填充 ${Object.keys(result.fields).length} 个控件 ID。审批定义 ID 仍需从审批后台编辑页 URL 填写，请检查分类映射后保存。`)
    } catch (cause) { setError(message(cause)) } finally { setSaving(false) }
  }
  async function saveAccount() { setSaving(true); setError(''); setNotice(''); try { await saveFeishuAccountOption(accountOptionId); setNotice('收款账户选项已保存。'); await load() } catch (cause) { setError(message(cause)) } finally { setSaving(false) } }
  const appSecretConfigured = Boolean(status?.connection?.hasAppSecret || status?.connectionDraft?.appSecretConfigured)
  const verificationTokenConfigured = Boolean(status?.connection?.hasVerificationToken || status?.connectionDraft?.verificationTokenConfigured)
  const eventCallbackUrl = `${window.location.origin}/trada/expenses/api/integrations/feishu/events`

  if (loading) return <LoadingState message="正在读取飞书集成配置..." />
  return <div className="feishu-integration">
    {error ? <ErrorState message={error} action={<Button onClick={() => setError('')}>关闭</Button>} /> : null}
    {notice ? <SuccessState message={notice} /> : null}
    <Panel title="我的飞书报销身份" hint="身份关联按当前账号隔离；收款账户由飞书原生页面处理">
      {!status?.connection ? <EmptyState message="管理员尚未配置飞书费用报销连接。" /> : !status.connection.enabled ? <EmptyState message="飞书费用报销连接已停用，请先由管理员重新启用。" /> : <div className="feishu-identity">
        <div className="feishu-identity__primary"><span className={status.identity ? 'feishu-status-chip feishu-status-chip--success' : 'feishu-status-chip'}>{status.identity ? '身份已连接' : '等待绑定'}</span><div><strong>{status.identity ? `已绑定：${status.identity.feishuUserName || status.identity.feishuUserId}` : '尚未绑定飞书账号'}</strong><span>绑定后，Expenses 才能以你的身份发起费用报销。</span></div></div>
        <div className="feishu-identity__management">{status.identity?.adminManaged ? <span>该审批身份由管理员统一配置，如需调整请联系管理员。</span> : <Button icon={<Link2 size={15} />} onClick={() => window.location.assign(feishuAuthorizeUrl())}>{status.identity ? '重新绑定飞书' : '绑定飞书账号'}</Button>}</div>
        {status.identity && accountWidgetType === 'account'
          ? <div className="feishu-identity__account"><strong>收款账户</strong><span>原生收款账户不在 Expenses 中选择；若飞书流程已配置固定默认账户，官方页面会按该配置带出。</span></div>
          : status.identity && !status.identity.adminManaged ? <><NativeSelectField id="feishu-account-option" label="收款账户" options={[{ value: '', label: '请选择飞书收款账户' }, ...accountOptions]} value={accountOptionId} onChange={setAccountOptionId} /><Button disabled={!accountOptionId.trim() || saving} icon={<Save size={15} />} onClick={() => void saveAccount()}>保存收款账户</Button></> : null}
      </div>}
    </Panel>
    {isPlatformAdmin ? <Panel title="飞书企业自建应用" hint="仅平台管理员可配置">
      <div className="feishu-config-statuses"><div className={`feishu-draft-status feishu-draft-status--${draftSaveState}`} role="status">{draftSaveState === 'restored' ? `已恢复未提交草稿（${new Date(draftSavedAt).toLocaleString('zh-CN')}）` : draftSaveState === 'saving' ? '正在自动保存草稿…' : draftSaveState === 'saved' ? `草稿已自动保存（${new Date(draftSavedAt).toLocaleString('zh-CN')}）` : draftSaveState === 'error' ? '草稿自动保存失败，请重试。' : '修改内容每 10 秒自动保存为草稿。'}</div>{status?.eventSync ? <div className="feishu-draft-status" role="status">事件同步队列：等待/重试 {status.eventSync.pending} 条，停止重试 {status.eventSync.failed} 条。</div> : null}</div>
      <section aria-labelledby="feishu-connection-heading" className="feishu-config-section">
      <div className="feishu-config-section__heading"><span>1</span><div><h3 id="feishu-connection-heading">连接与安全凭据</h3><p>Approval Code 用于事件匹配；审批定义 ID 取自飞书审批后台该流程编辑页 URL。密钥只会加密保存。</p></div></div>
      <FormGrid variant="default">
        <Field id="feishu-name" label="连接名称" value={draft.name} onChange={(value) => setDraft((current) => ({ ...current, name: value }))} />
        <Field id="feishu-app-id" label="App ID" value={draft.appId} onChange={(value) => setDraft((current) => ({ ...current, appId: value }))} />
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
        <Field id="feishu-tenant" label="Tenant Key（可选，用于绑定租户校验）" value={draft.tenantKey} onChange={(value) => setDraft((current) => ({ ...current, tenantKey: value }))} />
        <Field id="feishu-approval" label="Approval Code" value={draft.approvalCode} onChange={(value) => setDraft((current) => ({ ...current, approvalCode: value }))} />
        <Field id="feishu-approval-definition-id" label="审批定义 ID（飞书发起页）" required={draft.enabled} value={draft.approvalDefinitionId} onChange={(value) => setDraft((current) => ({ ...current, approvalDefinitionId: value }))} />
        <Field id="feishu-callback" label="OAuth 回调地址" value={draft.oauthRedirectUrl} onChange={(value) => setDraft((current) => ({ ...current, oauthRedirectUrl: value }))} />
        <Field id="feishu-event-callback" label="飞书事件回调地址（复制到开放平台）" readOnly value={eventCallbackUrl} onChange={() => undefined} />
        <NativeSelectField id="feishu-enabled" label="连接状态" options={[{ value: 'enabled', label: '启用' }, { value: 'disabled', label: '停用' }]} value={draft.enabled ? 'enabled' : 'disabled'} onChange={(value) => setDraft((current) => ({ ...current, enabled: value === 'enabled' }))} />
        <NativeSelectField id="feishu-submit-mode" label="提交模式" options={[{ value: 'review', label: '提交前确认关联审批' }, { value: 'automatic', label: '兼容旧配置（提交前仍需确认）' }]} value={draft.submitMode} onChange={(value) => setDraft((current) => ({ ...current, submitMode: value as 'review' | 'automatic' }))} />
      </FormGrid></section>
      <section aria-labelledby="feishu-fields-heading" className="feishu-config-section">
      <div className="feishu-config-section__heading"><span>2</span><div><h3 id="feishu-fields-heading">审批控件映射</h3><p>读取审批定义后自动填充；只有审批模板字段变更时才需要手工调整。</p></div></div>
      <FormGrid variant="default">
        {([['reason', '报销事由'], ['details', '费用明细'], ['detailType', '明细 / 报销类型'], ['detailContent', '明细 / 内容'], ['detailDate', '明细 / 日期'], ['detailAmount', '明细 / 金额'], ['account', '收款账户'], ['attachments', '附件']] as Array<[keyof FeishuFieldMapping, string]>).map(([key, label]) => <Field id={`feishu-field-${key}`} key={key} label={`${label}控件 ID`} value={draft.fields[key]} onChange={(value) => field(key, value)} />)}
      </FormGrid></section>
      <section aria-labelledby="feishu-categories-heading" className="feishu-config-section">
      <div className="feishu-config-section__heading"><span>3</span><div><h3 id="feishu-categories-heading">报销类型映射</h3><p>将 Expenses 分类对应到飞书审批模板中的报销类型选项。</p></div></div>
      <FormGrid variant="default">{categories.map((category) => reimbursementTypeOptions.length ? <NativeSelectField id={`feishu-category-${category}`} key={category} label={category} options={[{ value: '', label: '请选择飞书报销类型' }, ...reimbursementTypeOptions]} value={draft.categoryOptions[category] ?? ''} onChange={(value) => setDraft((current) => ({ ...current, categoryOptions: { ...current.categoryOptions, [category]: value } }))} /> : <Field id={`feishu-category-${category}`} key={category} label={`${category}选项 ID（首次连接）`} value={draft.categoryOptions[category] ?? ''} onChange={(value) => setDraft((current) => ({ ...current, categoryOptions: { ...current.categoryOptions, [category]: value } }))} />)}</FormGrid>
      </section>
      <div className="feishu-actions"><div><Button disabled={saving} icon={<Search size={15} />} onClick={() => void readDefinition()}>读取审批定义</Button><Button disabled={saving || !status?.connection} icon={<ShieldCheck size={15} />} onClick={() => void verify()}>校验审批定义</Button><Button disabled={saving || !status?.connection || !verificationTokenConfigured} icon={<ShieldCheck size={15} />} onClick={() => void subscribeEvents()}>订阅审批事件</Button><a href="https://open.feishu.cn/app" rel="noreferrer" target="_blank"><ExternalLink size={14} />打开飞书开放平台</a></div><Button disabled={saving} icon={<Save size={15} />} variant="primary" onClick={() => void saveConnection()}>保存加密配置</Button></div>
    </Panel> : null}
  </div>
}

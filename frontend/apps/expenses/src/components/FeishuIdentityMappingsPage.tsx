import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Pencil, Plus, Save } from 'lucide-react'
import { Button } from '@trada/ui/controls'
import { Field, FormGrid, NativeSelectField } from '@trada/ui/form'
import { Modal, ModalActions, Panel } from '@trada/ui/surfaces'
import { EmptyState, ErrorState, LoadingState, SuccessState } from '@trada/ui/states'

import { fetchFeishuIdentityLinks, fetchFeishuMappingAccounts, fetchFeishuOptions, fetchFeishuStatus, saveFeishuIdentityLink, type FeishuConnection, type FeishuIdentity, type FeishuMappingAccount } from '../api/client'

const emptyDraft = { authUserId: '', feishuUserId: '', feishuUserName: '', accountOptionId: '' }
function message(error: unknown) { return error instanceof Error ? error.message : '操作失败' }
function accountLabel(account: FeishuMappingAccount) { return `${account.displayName || account.username}（${account.username}）` }

export function FeishuIdentityMappingsPage({ preferredConnectionId = '', onConnectionChange }: { preferredConnectionId?: string; onConnectionChange?: (connectionId: string) => void }) {
  const [accounts, setAccounts] = useState<FeishuMappingAccount[]>([])
  const [links, setLinks] = useState<FeishuIdentity[]>([])
  const [accountOptions, setAccountOptions] = useState<Array<{ value: string; label: string }>>([])
  const [accountWidgetType, setAccountWidgetType] = useState('')
  const [draft, setDraft] = useState(emptyDraft)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [editorOpen, setEditorOpen] = useState(false)
  const [connections, setConnections] = useState<FeishuConnection[]>([])
  const [connectionId, setConnectionId] = useState(preferredConnectionId)
  const loadSequenceRef = useRef(0)

  const load = useCallback(async () => {
    const sequence = ++loadSequenceRef.current
    setLoading(true); setError('')
    let status: Awaited<ReturnType<typeof fetchFeishuStatus>> | null = null
    let statusError = ''
    try { status = await fetchFeishuStatus() } catch (cause) { statusError = message(cause) }
    if (sequence !== loadSequenceRef.current) return
    const requestedConnectionId = connectionId || preferredConnectionId
    const selectedConnectionId = status?.connections.some((connection) => connection.id === requestedConnectionId) ? requestedConnectionId : status?.defaultConnectionId || status?.connections[0]?.id || ''
    if (status) {
      setConnections(status.connections)
      setConnectionId(selectedConnectionId)
      if (selectedConnectionId !== preferredConnectionId) onConnectionChange?.(selectedConnectionId)
    }
    const [accountResult, linkResult, optionResult] = await Promise.allSettled([fetchFeishuMappingAccounts(), selectedConnectionId ? fetchFeishuIdentityLinks(selectedConnectionId) : Promise.resolve({ identityLinks: [] }), selectedConnectionId ? fetchFeishuOptions(selectedConnectionId) : Promise.resolve({ accountOptions: [], accountWidgetType: '', categoryOptions: [] })])
    if (sequence !== loadSequenceRef.current) return
    if (accountResult.status === 'fulfilled') setAccounts(accountResult.value.accounts)
    if (linkResult.status === 'fulfilled') setLinks(linkResult.value.identityLinks)
    if (optionResult.status === 'fulfilled') { setAccountOptions(optionResult.value.accountOptions); setAccountWidgetType(optionResult.value.accountWidgetType) }
    const errors = [statusError, ...[accountResult, linkResult, optionResult].filter((result): result is PromiseRejectedResult => result.status === 'rejected').map((result) => message(result.reason))].filter(Boolean)
    if (errors.length) setError([...new Set(errors)].join('；'))
    setLoading(false)
  }, [connectionId, onConnectionChange, preferredConnectionId])
  useEffect(() => { void load() }, [load])

  const accountById = useMemo(() => new Map(accounts.map((account) => [account.id, account])), [accounts])
  const eligibleAccounts = useMemo(() => accounts.filter((account) => account.status === 'active' && (account.isPlatformAdmin || account.grants.some((grant) => grant.moduleKey === 'expenses' && grant.enabled))), [accounts])
  const accountManagedByUser = ['textarea', 'input', 'account'].includes(accountWidgetType)
  function add() { setDraft(emptyDraft); setEditorOpen(true); setError(''); setNotice('') }
  function edit(link: FeishuIdentity) { setDraft({ authUserId: link.authUserId, feishuUserId: link.feishuUserId, feishuUserName: link.feishuUserName, accountOptionId: link.accountOptionId }); setEditorOpen(true); setError(''); setNotice('') }
  async function save() {
    setSaving(true); setError(''); setNotice('')
    try {
      await saveFeishuIdentityLink({ ...draft, connectionId })
      setNotice('账号绑定已保存。')
      setDraft(emptyDraft)
      setEditorOpen(false)
      await load()
    } catch (cause) { setError(message(cause)) } finally { setSaving(false) }
  }

  if (loading && !connections.length) return <LoadingState message="正在读取账号绑定..." />
  return <div className="feishu-mappings">
    {error ? <ErrorState message={error} action={<Button onClick={() => setError('')}>关闭</Button>} /> : null}
    {notice ? <SuccessState message={notice} /> : null}
    <Panel title="账号绑定管理" hint="账号绑定按飞书主体隔离，同一 Trada 用户可在不同飞书集成中分别绑定对应租户的飞书账号">
      <NativeSelectField id="feishu-mapping-connection" label="飞书主体 / 集成" options={connections.map((connection) => ({ value: connection.id, label: connection.name }))} value={connectionId} onChange={(nextConnectionId) => { setConnectionId(nextConnectionId); onConnectionChange?.(nextConnectionId) }} />
      <div className="feishu-mappings__toolbar"><p>当前只显示并修改所选飞书主体的账号绑定，不会影响其他主体。</p><Button icon={<Plus size={15} />} variant="primary" onClick={add}>新增账号绑定</Button></div>
      {links.length ? <div className="table-wrap table-viewport"><table>
        <thead><tr><th>Expenses 用户</th><th>飞书用户</th><th>收款账户</th><th>更新时间</th><th>操作</th></tr></thead>
        <tbody>{links.map((link) => {
          const account = accountById.get(link.authUserId)
          const accountOption = accountOptions.find((option) => option.value === link.accountOptionId)
          return <tr key={link.authUserId}><td>{account ? accountLabel(account) : '账号已不存在或不可见'}</td><td>{link.feishuUserName || '未填写名称'}</td><td>{['textarea', 'input'].includes(accountWidgetType) ? '用户在工作台维护' : accountWidgetType === 'account' ? '从飞书审批同步' : accountOption?.label || link.accountOptionId || '未配置'}</td><td>{new Date(link.updatedAt).toLocaleString('zh-CN')}</td><td><Button icon={<Pencil size={14} />} onClick={() => edit(link)}>编辑</Button></td></tr>
        })}</tbody>
      </table></div> : <EmptyState message="暂无账号绑定。" />}
    </Panel>
    <Modal className="feishu-mapping-modal" open={editorOpen} title={draft.authUserId && links.some((link) => link.authUserId === draft.authUserId) ? '编辑账号绑定' : '新增账号绑定'} onClose={() => { if (!saving) { setDraft(emptyDraft); setEditorOpen(false) } }}>
      <p className="feishu-mapping-modal__hint">飞书 user_id 必须来自当前企业自建应用所在租户，且一个飞书用户只能匹配一个 Trada 用户。</p>
      <FormGrid variant="default">
        <NativeSelectField id="feishu-mapping-trada-user" label="Trada 登录用户" options={[{ value: '', label: '请选择已开通 Expenses 的用户' }, ...eligibleAccounts.map((account) => ({ value: account.id, label: accountLabel(account) }))]} value={draft.authUserId} onChange={(authUserId) => setDraft((current) => ({ ...current, authUserId }))} />
        <Field id="feishu-mapping-user-id" label="飞书 user_id" value={draft.feishuUserId} onChange={(feishuUserId) => setDraft((current) => ({ ...current, feishuUserId }))} />
        <Field id="feishu-mapping-user-name" label="飞书用户名称（便于识别）" value={draft.feishuUserName} onChange={(feishuUserName) => setDraft((current) => ({ ...current, feishuUserName }))} />
        {['textarea', 'input'].includes(accountWidgetType) ? <p>报销款收款账户由该用户在 Expenses 报销工作台右上角自行维护。</p> : accountWidgetType === 'account' ? <p>原生收款账户从该用户已经提交的飞书审批同步。</p> : <NativeSelectField id="feishu-mapping-account" label="飞书收款账户" options={[{ value: '', label: '请选择飞书收款账户' }, ...accountOptions]} value={draft.accountOptionId} onChange={(accountOptionId) => setDraft((current) => ({ ...current, accountOptionId }))} />}
      </FormGrid>
      <ModalActions align="end"><Button disabled={saving || !draft.authUserId || !draft.feishuUserId.trim() || (!accountManagedByUser && !draft.accountOptionId)} icon={<Save size={15} />} variant="primary" onClick={() => void save()}>{saving ? '正在保存…' : '保存账号绑定'}</Button><Button disabled={saving} onClick={() => { setDraft(emptyDraft); setEditorOpen(false) }}>取消</Button></ModalActions>
    </Modal>
  </div>
}

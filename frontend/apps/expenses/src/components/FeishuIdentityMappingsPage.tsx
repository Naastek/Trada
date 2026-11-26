import { requestErrorMessage } from '../errorMessage'
import { TableActions } from '@trada/ui/layout'
import { ScrollArea } from '@trada/ui/scrollArea'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Pencil, Plus, Save } from 'lucide-react'
import { TextAction, Button } from '@trada/ui/controls'
import { Field, FormGrid, SearchField, SelectField } from '@trada/ui/form'
import { HelpTip, Modal, ModalActions, Panel } from '@trada/ui/surfaces'
import { EmptyState, ErrorState, LoadingState, SuccessState } from '@trada/ui/states'
import { DataTableColumnGroup, TableEmptyState, TableToolbar, type DataTableColumnSpec } from '@trada/ui/table'

import { fetchFeishuIdentityLinks, fetchFeishuMappingAccounts, fetchFeishuOptions, fetchFeishuStatus, saveFeishuIdentityLink, type FeishuConnection, type FeishuIdentity, type FeishuMappingAccount } from '../api/client'

const emptyDraft = { authUserId: '', feishuUserId: '', feishuUserName: '', accountOptionId: '' }
function message(error: unknown) { return requestErrorMessage(error, '操作失败') }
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
  const [query, setQuery] = useState('')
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
  const accountManagedByUser = ['textarea', 'input'].includes(accountWidgetType)
  const nativeAccountUnsupported = accountWidgetType === 'account'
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

  const filteredLinks = useMemo(() => {
    const normalized = query.trim().toLowerCase()
    if (!normalized) return links
    return links.filter((link) => {
      const account = accountById.get(link.authUserId)
      const haystack = [
        account ? accountLabel(account) : '',
        link.feishuUserName,
        link.feishuUserId,
        link.accountOptionId,
      ].join(' ').toLowerCase()
      return haystack.includes(normalized)
    })
  }, [accountById, links, query])

  if (loading && !connections.length) return <LoadingState message="正在读取账号绑定..." />
  return <div className="feishu-mappings">
    {error ? <ErrorState message={error} action={<Button onClick={() => setError('')}>关闭</Button>} /> : null}
    {notice ? <SuccessState message={notice} /> : null}
    <Panel title="账号绑定管理" titleHint="账号绑定按飞书主体隔离；同一 Trada 用户可在不同飞书集成中分别绑定对应租户的飞书账号。">
      <SelectField ariaLabel="飞书主体 / 集成" label="飞书主体 / 集成" options={connections.map((connection) => ({ value: connection.id, label: connection.name }))} sortOptions={false} value={connectionId} onChange={(nextConnectionId) => { setConnectionId(nextConnectionId); onConnectionChange?.(nextConnectionId) }} />
      <TableToolbar
        actions={<Button icon={<Plus size={15} />} variant="primary" onClick={add}>新增账号绑定</Button>}
        activeFilters={query.trim() ? [{ key: 'query', label: '关键词', value: query.trim(), onRemove: () => setQuery('') }] : undefined}
        label="筛选账号绑定"
        summary={`共 ${filteredLinks.length} 条`}
        onReset={query.trim() ? () => setQuery('') : undefined}
      >
        <SearchField ariaLabel="搜索账号绑定" clearable placeholder="搜索用户或飞书名称" value={query} onValueChange={setQuery} />
      </TableToolbar>
      {links.length ? <ScrollArea className="trada-table-scroll-area" viewportClassName="table-wrap table-viewport" ><table className="trada-data-table">
        <DataTableColumnGroup columns={[{ key: 'user', width: 'identity' }, { key: 'feishu', width: 'identity' }, { key: 'account', width: 'content' }, { key: 'updated', width: 'date' }, { key: 'actions', width: 'actions' }] satisfies readonly DataTableColumnSpec[]} stickyFirstColumn />
        <thead><tr><th>Expenses 用户</th><th>飞书用户</th><th>收款账户</th><th>更新时间</th><th>操作</th></tr></thead>
        <tbody>{filteredLinks.length ? filteredLinks.map((link) => {
          const account = accountById.get(link.authUserId)
          const accountOption = accountOptions.find((option) => option.value === link.accountOptionId)
          return <tr key={link.authUserId}><td>{account ? accountLabel(account) : '账号已不存在或不可见'}</td><td>{link.feishuUserName || '未填写名称'}</td><td>{['textarea', 'input'].includes(accountWidgetType) ? '用户在工作台维护' : accountWidgetType === 'account' ? '当前流程控件不受 OpenAPI 支持' : accountOption?.label || link.accountOptionId || '未配置'}</td><td>{new Date(link.updatedAt).toLocaleString('zh-CN')}</td><td><TableActions><TextAction icon={<Pencil size={14} />} onClick={() => edit(link)}>编辑</TextAction></TableActions></td></tr>
        }) : <TableEmptyState colSpan={5} title="无匹配的账号绑定" action={<TextAction onClick={() => setQuery('')}>清空筛选</TextAction>} />}</tbody>
      </table></ScrollArea> : <EmptyState message="暂无账号绑定。" />}
    </Panel>
    <Modal className="feishu-mapping-modal" mobilePresentation="sheet" open={editorOpen} title={draft.authUserId && links.some((link) => link.authUserId === draft.authUserId) ? '编辑账号绑定' : '新增账号绑定'} onClose={() => { if (!saving) { setDraft(emptyDraft); setEditorOpen(false) } }}>
      <FormGrid variant="default">
        <SelectField description={<HelpTip content="该绑定仅作用于当前飞书主体；切换主体后请重新核对对应账号。" label="账号绑定背景说明" />} ariaLabel="Trada 登录用户" emptyLabel="请选择已开通 Expenses 的用户" label="Trada 登录用户" options={eligibleAccounts.map((account) => ({ value: account.id, label: accountLabel(account) }))} sortOptions={false} value={draft.authUserId} onChange={(authUserId) => setDraft((current) => ({ ...current, authUserId }))} />
        <label className="field"><span>飞书 user_id</span><input aria-describedby="feishu-mapping-user-id-description" aria-label="飞书 user_id" value={draft.feishuUserId} onChange={(event) => setDraft((current) => ({ ...current, feishuUserId: event.target.value }))} /><small className="field__description" id="feishu-mapping-user-id-description">当前企业账号；一个飞书账号只能绑定一个 Trada 用户。</small></label>
        <Field id="feishu-mapping-user-name" label="飞书用户名称（便于识别）" value={draft.feishuUserName} onChange={(feishuUserName) => setDraft((current) => ({ ...current, feishuUserName }))} />
        {['textarea', 'input'].includes(accountWidgetType) ? <p>报销款收款账户由该用户在 Expenses 报销工作台右上角自行维护。</p> : accountWidgetType === 'account' ? <p>当前流程使用飞书 OpenAPI 不支持的原生收款账户控件；请先把审批定义改为多行文本控件并重新校验。</p> : <SelectField ariaLabel="飞书收款账户" emptyLabel="请选择飞书收款账户" label="飞书收款账户" options={accountOptions} sortOptions={false} value={draft.accountOptionId} onChange={(accountOptionId) => setDraft((current) => ({ ...current, accountOptionId }))} />}
      </FormGrid>
      <ModalActions align="end"><Button disabled={saving || nativeAccountUnsupported || !draft.authUserId || !draft.feishuUserId.trim() || (!accountManagedByUser && !draft.accountOptionId)} icon={<Save size={15} />} variant="primary" onClick={() => void save()} loading={saving}>{'保存账号绑定'}</Button><Button disabled={saving} onClick={() => { setDraft(emptyDraft); setEditorOpen(false) }}>取消</Button></ModalActions>
    </Modal>
  </div>
}

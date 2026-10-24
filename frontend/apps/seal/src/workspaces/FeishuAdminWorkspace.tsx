import { notifyFeishuIntegrationNavigation } from '../../../../integrations/feishuIdentity/navigation'
import { ChoiceSelectControl } from '@trada/ui/choiceSelect'
import { Button, TextAction } from '@trada/ui/controls'
import { CheckboxField, DisplayField, Field, SelectField } from '@trada/ui/form'
import { TableActions } from '@trada/ui/layout'
import { EmptyState, LoadingState } from '@trada/ui/states'
import { Modal, ModalActions, Panel, useConfirmDialog } from '@trada/ui/surfaces'
import { TableEmptyState } from '@trada/ui/table'
import { Link2, Plus, Save } from 'lucide-react'
import { useCallback, useEffect, useImperativeHandle, useMemo, useState, type Ref } from 'react'

import type { FeishuApprovalFieldMapping, FeishuApprovalOptionControl, SealAssetFolder, SealAssetVersion } from '../../shared/types'
import { deleteFeishuIdentityLink, fetchFeishuAdminConfiguration, fetchFeishuApprovalOptions, requestErrorMessage, saveFeishuConnection, saveFeishuConnectionMapping, saveFeishuIdentityLink, type FeishuAdminConfiguration } from '../api/client'
import { dispatchToast } from '../components/toastEvents'
import { hasFeishuConnectionDraftContent, useFeishuConnectionDraftAutosave, type FeishuConnectionDraftForm, } from '../workspaces/useFeishuConnectionDraftAutosave'


const EMPTY_FEISHU_FIELDS: FeishuApprovalFieldMapping = {
  company: '', stampTypes: '', reason: '', attachments: '', title: '',
}

interface FeishuCompanyRow {
  rowId: string
  optionId: string
  companyName: string
  folderId: string
}

interface FeishuStampRow {
  rowId: string
  companyOptionId: string
  optionId: string
  stampName: string
  assetId: string
}

type FeishuConnectionForm = FeishuConnectionDraftForm

const EMPTY_FEISHU_CONNECTION_FORM: FeishuConnectionForm = {
  id: '', expectedUpdatedAt: '', name: '', appId: '', appSecret: '', verificationToken: '', tenantKey: '',
  approvalCode: '', oauthRedirectUrl: '', enabled: true,
}

function mappingRowId() {
  return `mapping-${Date.now()}-${Math.random().toString(16).slice(2)}`
}

function feishuMappingSignature(fields: FeishuApprovalFieldMapping, companies: FeishuCompanyRow[], stamps: FeishuStampRow[], ignoredStampOptionIds: string[] | undefined) {
  return JSON.stringify({
    fields: {
      company: fields.company?.trim() ?? '', stampTypes: fields.stampTypes?.trim() ?? '', reason: fields.reason?.trim() ?? '',
      attachments: fields.attachments?.trim() ?? '', title: fields.title?.trim() ?? '',
    },
    companies: companies.map(({ optionId, companyName, folderId }) => ({
      optionId: optionId.trim(), companyName: companyName.trim(), folderId,
    })).sort((left, right) => left.optionId.localeCompare(right.optionId)),
    stamps: stamps.map(({ companyOptionId, optionId, stampName, assetId }) => ({
      companyOptionId: companyOptionId.trim(), optionId: optionId.trim(), stampName: stampName.trim(), assetId,
    })).sort((left, right) => `${left.companyOptionId}:${left.optionId}`.localeCompare(`${right.companyOptionId}:${right.optionId}`)),
    ignoredStampOptionIds: [...(ignoredStampOptionIds ?? [])].map((optionId) => optionId.trim()).filter(Boolean).sort(),
  })
}
function formatDraftSavedTime(value: string) {
  if (!value) return ''
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleTimeString('zh-CN', { hour12: false })
}

export interface FeishuAdminWorkspaceHandle {
  startNewConnection: () => Promise<void>
  prepareLeave: () => Promise<boolean>
  closeForNavigation: () => void
}

interface Props {
  ref: Ref<FeishuAdminWorkspaceHandle>
  active: boolean
  assetFolders: SealAssetFolder[]
  stampLibraryAssets: SealAssetVersion[]
  isSaving: boolean
  setIsSaving: (value: boolean) => void
  setError: (value: string) => void
  loadBootstrap: () => Promise<void>
  confirm: ReturnType<typeof useConfirmDialog>['confirm']
}

export function FeishuAdminWorkspace({ ref, active, assetFolders, stampLibraryAssets, isSaving, setIsSaving, setError, loadBootstrap, confirm }: Props) {
  const [feishuAdmin, setFeishuAdmin] = useState<FeishuAdminConfiguration | null>(null)
  const [feishuFields, setFeishuFields] = useState<FeishuApprovalFieldMapping>(EMPTY_FEISHU_FIELDS)
  const [feishuCompanyRows, setFeishuCompanyRows] = useState<FeishuCompanyRow[]>([])
  const [feishuStampRows, setFeishuStampRows] = useState<FeishuStampRow[]>([])
  const [ignoredStampOptionIds, setIgnoredStampOptionIds] = useState<string[]>([])
  const [feishuApprovalControls, setFeishuApprovalControls] = useState<FeishuApprovalOptionControl[]>([])
  const [feishuApprovalOptionsLoading, setFeishuApprovalOptionsLoading] = useState(false)
  const [selectedFeishuConnectionId, setSelectedFeishuConnectionId] = useState(() => new URLSearchParams(window.location.search).get('connection') ?? '')
  const [feishuIdentityForm, setFeishuIdentityForm] = useState({ connectionId: '', feishuUserId: '', feishuUserName: '', authUserId: '' })
  const [feishuConnectionForm, setFeishuConnectionForm] = useState<FeishuConnectionForm>(EMPTY_FEISHU_CONNECTION_FORM)
  const [creatingFeishuConnection, setCreatingFeishuConnection] = useState(false)
  const [feishuConfigModalOpen, setFeishuConfigModalOpen] = useState(false)

  const onFeishuDraftSaved = useCallback((draft: NonNullable<FeishuAdminConfiguration['connectionDraft']>) => {
    setFeishuAdmin((current) => current ? { ...current, connectionDraft: draft } : current)
  }, [])
  const onFeishuDraftError = useCallback((message: string) => setError(message), [setError])
  const feishuDraftAutosave = useFeishuConnectionDraftAutosave({
    enabled: creatingFeishuConnection && feishuConfigModalOpen,
    form: feishuConnectionForm,
    onDraftSaved: onFeishuDraftSaved,
    onError: onFeishuDraftError,
  })

  const selectedFeishuConnection = feishuAdmin?.connections.find((item) => item.id === selectedFeishuConnectionId)
  const feishuCompanyControl = feishuApprovalControls.find((control) => control.id === feishuFields.company)
  const feishuCompanyOptions = feishuCompanyControl?.options ?? []
  const feishuStampControl = feishuApprovalControls.find((control) => control.id === feishuFields.stampTypes)
  const feishuStampOptions = feishuStampControl?.options ?? []
  const electronicStampOptions = feishuStampOptions.filter((option) => !ignoredStampOptionIds.includes(option.id))
  const feishuConnectionDirty = useMemo(() => {
    if (creatingFeishuConnection) {
      return hasFeishuConnectionDraftContent(feishuConnectionForm)
    }
    if (!selectedFeishuConnection) return false
    return Boolean(
      feishuConnectionForm.appSecret.trim() ||
      feishuConnectionForm.verificationToken.trim() ||
      feishuConnectionForm.name.trim() !== selectedFeishuConnection.name ||
      feishuConnectionForm.appId.trim() !== selectedFeishuConnection.appId ||
      feishuConnectionForm.tenantKey.trim() !== selectedFeishuConnection.tenantKey ||
      feishuConnectionForm.approvalCode.trim() !== selectedFeishuConnection.approvalCode ||
      feishuConnectionForm.oauthRedirectUrl.trim() !== selectedFeishuConnection.oauthRedirectUrl ||
      feishuConnectionForm.enabled !== selectedFeishuConnection.enabled
    )
  }, [creatingFeishuConnection, feishuConnectionForm, selectedFeishuConnection])
  const feishuMappingDirty = useMemo(() => {
    if (!selectedFeishuConnection) return false
    const persistedCompanies = Object.entries(selectedFeishuConnection.companyOptions).map(([optionId, mapping]) => ({
      rowId: optionId, optionId, companyName: mapping.companyName, folderId: mapping.folderId,
    }))
    const persistedStamps = Object.entries(selectedFeishuConnection.stampMappings).flatMap(([companyOptionId, mappings]) =>
      Object.entries(mappings).map(([optionId, mapping]) => ({
        rowId: `${companyOptionId}:${optionId}`, companyOptionId, optionId,
        stampName: mapping.stampName ?? '', assetId: mapping.assetId,
      })),
    )
    return feishuMappingSignature(feishuFields, feishuCompanyRows, feishuStampRows, ignoredStampOptionIds) !==
      feishuMappingSignature(selectedFeishuConnection.fields, persistedCompanies, persistedStamps, selectedFeishuConnection.ignoredStampOptionIds)
  }, [feishuCompanyRows, feishuFields, feishuStampRows, ignoredStampOptionIds, selectedFeishuConnection])

  const loadFeishuAdmin = useCallback(async () => {
    setIsSaving(true)
    setError('')
    try {
      const configuration = await fetchFeishuAdminConfiguration()
      setFeishuAdmin(configuration)
      setSelectedFeishuConnectionId((current) => current || configuration.connections[0]?.id || '')
      setFeishuIdentityForm((current) => ({
        ...current,
        connectionId: current.connectionId || configuration.connections[0]?.id || '',
        authUserId: current.authUserId || configuration.profiles.find((profile) => profile.feishuCaseEligible)?.authUserId || '',
      }))
    } catch (loadError) {
      setError(requestErrorMessage(loadError, '飞书集成配置加载失败'))
    } finally {
      setIsSaving(false)
    }
  }, [setError, setIsSaving])

  useEffect(() => {
    if (!active || feishuAdmin) return
    void loadFeishuAdmin()
  }, [active, feishuAdmin, loadFeishuAdmin])

  const loadFeishuApprovalOptions = useCallback(async (connectionId: string) => {
    if (!connectionId) {
      setFeishuApprovalControls([])
      return
    }
    setFeishuApprovalOptionsLoading(true)
    setError('')
    try {
      const response = await fetchFeishuApprovalOptions(connectionId)
      setFeishuApprovalControls(Array.isArray(response.controls) ? response.controls : [])
    } catch (loadError) {
      setFeishuApprovalControls([])
      setError(requestErrorMessage(loadError, '获取飞书审批选项失败'))
    } finally {
      setFeishuApprovalOptionsLoading(false)
    }
  }, [setError])

  useEffect(() => {
    if (!feishuConfigModalOpen || !selectedFeishuConnectionId) return
    void loadFeishuApprovalOptions(selectedFeishuConnectionId)
  }, [feishuConfigModalOpen, loadFeishuApprovalOptions, selectedFeishuConnectionId])

  const resetFeishuEditor = useCallback((connection?: FeishuAdminConfiguration['connections'][number]) => {
    if (!connection) {
      setFeishuConnectionForm({ ...EMPTY_FEISHU_CONNECTION_FORM })
      setFeishuFields({ ...EMPTY_FEISHU_FIELDS })
      setFeishuCompanyRows([])
      setFeishuStampRows([])
      setIgnoredStampOptionIds([])
      return
    }
    setCreatingFeishuConnection(false)
    setFeishuConnectionForm({
      id: connection.id,
      expectedUpdatedAt: connection.connectionUpdatedAt,
      name: connection.name,
      appId: connection.appId,
      appSecret: '',
      verificationToken: '',
      tenantKey: connection.tenantKey,
      approvalCode: connection.approvalCode,
      oauthRedirectUrl: connection.oauthRedirectUrl,
      enabled: connection.enabled,
    })
    setFeishuFields({ ...EMPTY_FEISHU_FIELDS, ...connection.fields })
    setFeishuCompanyRows(Object.entries(connection.companyOptions).map(([optionId, mapping]) => ({
      rowId: mappingRowId(), optionId, companyName: mapping.companyName, folderId: mapping.folderId,
    })))
    setFeishuStampRows(Object.entries(connection.stampMappings).flatMap(([companyOptionId, mappings]) =>
      Object.entries(mappings).map(([optionId, mapping]) => ({
        rowId: mappingRowId(), companyOptionId, optionId, stampName: mapping.stampName ?? '', assetId: mapping.assetId,
      })),
    ))
    setIgnoredStampOptionIds(connection.ignoredStampOptionIds ?? [])
  }, [])

  useEffect(() => {
    const connection = feishuAdmin?.connections.find((item) => item.id === selectedFeishuConnectionId)
    if (!connection) return
    resetFeishuEditor(connection)
  }, [feishuAdmin, resetFeishuEditor, selectedFeishuConnectionId])


  async function saveCurrentFeishuMapping() {
    if (!selectedFeishuConnectionId) return
    const companyOptionIds = feishuCompanyRows.map((row) => row.optionId.trim())
    const stampKeys = feishuStampRows.map((row) => `${row.companyOptionId.trim()}::${row.optionId.trim()}`)
    if (new Set(companyOptionIds).size !== companyOptionIds.length || new Set(stampKeys).size !== stampKeys.length) {
      setError('飞书公司选项 ID 或公司内印章选项 ID 不能重复')
      return
    }
    const companyOptions = Object.fromEntries(feishuCompanyRows.map((row) => [row.optionId.trim(), {
      companyName: feishuCompanyOptions.find((option) => option.id === row.optionId.trim())?.label ?? row.companyName.trim(),
      folderId: row.folderId,
    }]))
    const stampMappings: Record<string, Record<string, { assetId: string; stampName?: string }>> = {}
    for (const row of feishuStampRows) {
      const companyOptionId = row.companyOptionId.trim()
      stampMappings[companyOptionId] ??= {}
      stampMappings[companyOptionId][row.optionId.trim()] = { assetId: row.assetId, stampName: row.stampName.trim() || undefined }
    }
    setIsSaving(true)
    setError('')
    try {
      const response = await saveFeishuConnectionMapping(selectedFeishuConnectionId, {
        expectedUpdatedAt: selectedFeishuConnection?.updatedAt ?? '', fields: feishuFields, companyOptions, stampMappings, ignoredStampOptionIds,
      })
      setFeishuAdmin((current) => current ? {
        ...current,
        connections: current.connections.map((connection) => connection.id === response.connection.id ? response.connection : connection),
      } : current)
      dispatchToast('飞书审批字段及印章映射已保存。', 'success')
    } catch (saveError) {
      setError(requestErrorMessage(saveError, '飞书流程映射保存失败'))
    } finally {
      setIsSaving(false)
    }
  }

  async function startNewFeishuConnection() {
    if (feishuMappingDirty) {
      const confirmed = await confirm({
        title: '新增飞书连接',
        message: '当前流程映射尚未保存。继续后，这些修改不会保留。',
        confirmLabel: '放弃修改并新增',
      })
      if (!confirmed) return
    }
    setError('')
    const draft = feishuAdmin?.connectionDraft
    const draftForm: FeishuConnectionForm = draft ? {
      id: draft.id,
      expectedUpdatedAt: '',
      name: draft.name,
      appId: draft.appId,
      appSecret: '',
      verificationToken: '',
      tenantKey: draft.tenantKey,
      approvalCode: draft.approvalCode,
      oauthRedirectUrl: draft.oauthRedirectUrl,
      enabled: draft.enabled,
    } : { ...EMPTY_FEISHU_CONNECTION_FORM }
    setCreatingFeishuConnection(true)
    setSelectedFeishuConnectionId('')
    setFeishuConnectionForm(draftForm)
    feishuDraftAutosave.restore(draft ?? null, draftForm)
    setFeishuFields({ ...EMPTY_FEISHU_FIELDS })
    setFeishuCompanyRows([])
    setFeishuStampRows([])
    setIgnoredStampOptionIds([])
    setFeishuApprovalControls([])
    setFeishuIdentityForm((current) => ({ ...current, connectionId: '', feishuUserId: '', feishuUserName: '' }))
    setFeishuConfigModalOpen(true)
  }

  async function saveCurrentFeishuConnection() {
    const connectionId = feishuConnectionForm.id.trim()
    if (!connectionId) {
      setError('请先填写连接 ID')
      return
    }
    if (feishuDraftAutosave.pendingRequestRef.current && !await feishuDraftAutosave.pendingRequestRef.current) return
    feishuDraftAutosave.setValidating(true)
    setIsSaving(true)
    setError('')
    try {
      const response = await saveFeishuConnection(connectionId, feishuConnectionForm)
      setFeishuAdmin((current) => current ? {
        ...current,
        connectionDraft: null,
        connections: [...current.connections.filter((connection) => connection.id !== response.connection.id), response.connection]
          .sort((left, right) => left.name.localeCompare(right.name, 'zh-Hans-CN')),
      } : current)
      setSelectedFeishuConnectionId(response.connection.id)
      setFeishuIdentityForm((current) => ({ ...current, connectionId: response.connection.id }))
      setCreatingFeishuConnection(false)
      feishuDraftAutosave.restore(null, {
        ...feishuConnectionForm,
        expectedUpdatedAt: response.connection.connectionUpdatedAt,
        appSecret: '',
        verificationToken: '',
      })
      setFeishuConnectionForm((current) => ({
        ...current,
        expectedUpdatedAt: response.connection.connectionUpdatedAt,
        appSecret: '',
        verificationToken: '',
      }))
      if (response.connection.id === selectedFeishuConnectionId) {
        await loadFeishuApprovalOptions(response.connection.id)
      }
      await loadBootstrap()
      dispatchToast('飞书连接已验证并保存。', 'success')
    } catch (saveError) {
      setError(requestErrorMessage(saveError, '飞书连接验证或保存失败'))
    } finally {
      feishuDraftAutosave.setValidating(false)
      setIsSaving(false)
    }
  }

  async function selectFeishuConnection(connectionId: string) {
    if (connectionId === selectedFeishuConnectionId) return true
    if (feishuMappingDirty) {
      const confirmed = await confirm({
        title: '切换飞书连接',
        message: '当前连接的流程映射尚未保存。切换后，这些修改不会保留。',
        confirmLabel: '放弃修改并切换',
      })
      if (!confirmed) return false
    }
    setSelectedFeishuConnectionId(connectionId)
    notifyFeishuIntegrationNavigation('seal', connectionId)
    setFeishuIdentityForm((current) => ({ ...current, connectionId }))
    return true
  }

  async function openFeishuConnectionConfig(connectionId: string) {
    if (!await selectFeishuConnection(connectionId)) return
    setError('')
    setCreatingFeishuConnection(false)
    setFeishuConfigModalOpen(true)
  }

  async function closeFeishuConnectionConfig() {
    if (creatingFeishuConnection) {
      if (!await saveCurrentFeishuConnectionDraftIfNeeded()) return
      setFeishuConfigModalOpen(false)
      return
    }
    if (feishuConnectionDirty || feishuMappingDirty) {
      const confirmed = await confirm({
        title: '关闭飞书配置',
        message: '当前连接信息或流程映射尚未保存。关闭后，这些修改不会保留。',
        confirmLabel: '放弃修改并关闭',
      })
      if (!confirmed) return
      resetFeishuEditor(selectedFeishuConnection)
    }
    setFeishuConfigModalOpen(false)
  }

  async function saveCurrentFeishuConnectionDraftIfNeeded() {
    return feishuDraftAutosave.persist()
  }

  async function saveCurrentFeishuIdentity() {
    setIsSaving(true)
    setError('')
    try {
      const response = await saveFeishuIdentityLink(feishuIdentityForm)
      setFeishuAdmin((current) => current ? {
        ...current,
        identityLinks: [...current.identityLinks.filter((link) => link.id !== response.link.id && !(
          link.connectionId === response.link.connectionId && (link.feishuUserId === response.link.feishuUserId || link.authUserId === response.link.authUserId)
        )), response.link],
      } : current)
      setFeishuIdentityForm((current) => ({ ...current, feishuUserId: '', feishuUserName: '' }))
      dispatchToast('飞书用户匹配已保存。', 'success')
    } catch (saveError) {
      setError(requestErrorMessage(saveError, '飞书用户匹配保存失败'))
    } finally {
      setIsSaving(false)
    }
  }

  async function removeFeishuIdentity(id: string) {
    const confirmed = await confirm({
      title: '解除飞书用户匹配',
      message: '解除后，新通过的飞书审批将无法推送给该 Trada 用户，直到重新匹配。',
      confirmLabel: '解除匹配',
    })
    if (!confirmed) return
    setIsSaving(true)
    setError('')
    try {
      await deleteFeishuIdentityLink(id)
      setFeishuAdmin((current) => current ? { ...current, identityLinks: current.identityLinks.filter((link) => link.id !== id) } : current)
    } catch (deleteError) {
      setError(requestErrorMessage(deleteError, '飞书用户匹配解除失败'))
    } finally {
      setIsSaving(false)
    }
  }


  useEffect(() => {
    if (!feishuConnectionDirty && !feishuMappingDirty) return
    const guard = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = '' }
    window.addEventListener('beforeunload', guard)
    return () => window.removeEventListener('beforeunload', guard)
  }, [feishuConnectionDirty, feishuMappingDirty])

  async function prepareLeave() {
    if (creatingFeishuConnection) return saveCurrentFeishuConnectionDraftIfNeeded()
    if (feishuConnectionDirty || feishuMappingDirty) {
      const confirmed = await confirm({
        title: '放弃未保存的飞书配置',
        message: '当前连接信息或流程映射尚未保存。离开后，这些修改不会生效。',
        confirmLabel: '放弃修改并离开',
      })
      if (!confirmed) return false
      resetFeishuEditor(selectedFeishuConnection)
    }
    return true
  }
  useImperativeHandle(ref, () => ({
    startNewConnection: startNewFeishuConnection,
    prepareLeave,
    closeForNavigation: () => setFeishuConfigModalOpen(false),
  }))
  if (!active) return null
  return (
<section className="feishu-admin-view" aria-label="飞书集成配置">
            {!feishuAdmin ? (
              <LoadingState message="正在加载飞书集成配置..." />
            ) : (
              <>
                <Panel title="飞书连接" titleHint="一个 Seal 可以连接多个飞书租户；每个连接分别维护审批字段、公司印章和用户匹配。">
                  <div className="feishu-connection-summary">
                    <div className="feishu-connection-count" aria-label={`已配置 ${feishuAdmin.connections.length} 个飞书连接`}>
                      <strong>{feishuAdmin.connections.length}</strong>
                      <span>个连接</span>
                    </div>
                  </div>
                  {feishuAdmin.connections.length === 0 ? (
                    <div className="feishu-empty-state">
                      <EmptyState title="尚未配置飞书连接" message="新建后可继续设置附件等审批字段、公司印章，以及飞书用户 ID 与 Trada 用户匹配。" />
                    </div>
                  ) : (
                    <div className="feishu-connection-list">
                      {feishuAdmin.connections.map((connection) => {
                        const identityCount = feishuAdmin.identityLinks.filter((link) => link.connectionId === connection.id).length
                        const fieldCount = [connection.fields.company, connection.fields.stampTypes, connection.fields.reason, connection.fields.attachments].filter(Boolean).length
                        return (
                          <article className="feishu-connection-card" key={connection.id}>
                            <div>
                              <strong>{connection.name}</strong>
                              <span>{connection.id}</span>
                            </div>
                            <dl>
                              <div><dt>状态</dt><dd>{connection.enabled ? '已启用' : '已停用'}</dd></div>
                              <div><dt>必填字段</dt><dd>{fieldCount}/4</dd></div>
                              <div><dt>用户匹配</dt><dd>{identityCount}</dd></div>
                            </dl>
                            <Button disabled={isSaving} onClick={() => void openFeishuConnectionConfig(connection.id)}>配置</Button>
                          </article>
                        )
                      })}
                    </div>
                  )}
                </Panel>

                <Modal
                  className="feishu-config-modal"
                  closeOnEscape={!isSaving}
                  hideCloseButton={isSaving}
                  open={feishuConfigModalOpen}
                  title={creatingFeishuConnection ? '新建飞书连接' : `配置飞书连接，${selectedFeishuConnection?.name ?? ''}`}
                  onClose={isSaving ? () => undefined : () => void closeFeishuConnectionConfig()}
                >
                  <div className="feishu-config-modal__body">
                  <Panel title="1. 基础连接" titleHint="填写企业自建应用信息并验证。密钥只会加密保存，不会回显。">
                  <form className="feishu-connection-form" onSubmit={(event) => { event.preventDefault(); void saveCurrentFeishuConnection() }}>
                  <div className="feishu-field-grid feishu-connection-fields">
                    <Field disabled={!creatingFeishuConnection && Boolean(selectedFeishuConnectionId)} label="连接 ID" placeholder="tenant-a" value={feishuConnectionForm.id} onChange={(id) => setFeishuConnectionForm((current) => ({ ...current, id }))} />
                    <Field label="连接名称" placeholder="主体 A 飞书" value={feishuConnectionForm.name} onChange={(name) => setFeishuConnectionForm((current) => ({ ...current, name }))} />
                    <Field label="App ID" placeholder="cli_xxx" value={feishuConnectionForm.appId} onChange={(appId) => setFeishuConnectionForm((current) => ({ ...current, appId }))} />
                    <Field autoComplete="new-password" label="App Secret" placeholder={selectedFeishuConnection?.appSecretConfigured || feishuDraftAutosave.secrets.appSecretConfigured ? '已安全保存；留空保持不变' : '必填'} type="password" value={feishuConnectionForm.appSecret} onChange={(appSecret) => setFeishuConnectionForm((current) => ({ ...current, appSecret }))} />
                    <Field autoComplete="new-password" label="Verification Token" placeholder={selectedFeishuConnection?.verificationTokenConfigured || feishuDraftAutosave.secrets.verificationTokenConfigured ? '已安全保存；留空保持不变' : '必填'} type="password" value={feishuConnectionForm.verificationToken} onChange={(verificationToken) => setFeishuConnectionForm((current) => ({ ...current, verificationToken }))} />
                    <Field label="Tenant Key（可选）" value={feishuConnectionForm.tenantKey} onChange={(tenantKey) => setFeishuConnectionForm((current) => ({ ...current, tenantKey }))} />
                    <Field label="审批定义 Code" value={feishuConnectionForm.approvalCode} onChange={(approvalCode) => setFeishuConnectionForm((current) => ({ ...current, approvalCode }))} />
                    <Field label="OAuth 回调地址" placeholder="https://.../oauth/callback" value={feishuConnectionForm.oauthRedirectUrl} onChange={(oauthRedirectUrl) => setFeishuConnectionForm((current) => ({ ...current, oauthRedirectUrl }))} />
                    <CheckboxField
                      checked={feishuConnectionForm.enabled}
                      className="feishu-enabled-field"
                      label="启用该连接"
                      onCheckedChange={(enabled) => setFeishuConnectionForm((current) => ({ ...current, enabled }))}
                    />
                  </div>
                  {feishuConnectionForm.id.trim() ? (
                    <p className="muted">飞书事件回调地址：{window.location.origin}/trada/seal/api/integrations/feishu/{encodeURIComponent(feishuConnectionForm.id.trim())}/events</p>
                  ) : null}
                  {creatingFeishuConnection ? (
                    <p aria-live="polite" className={`feishu-draft-status feishu-draft-status--${feishuDraftAutosave.status}`}>
                      {feishuDraftAutosave.status === 'saving' ? '正在自动保存草稿…' : null}
                      {feishuDraftAutosave.status === 'pending' ? '已修改，将在 10 秒内自动保存草稿。' : null}
                      {feishuDraftAutosave.status === 'saved' ? `草稿已自动保存${formatDraftSavedTime(feishuDraftAutosave.savedAt) ? `，${formatDraftSavedTime(feishuDraftAutosave.savedAt)}` : ''}` : null}
                      {feishuDraftAutosave.status === 'restored' ? `已恢复上次草稿${formatDraftSavedTime(feishuDraftAutosave.savedAt) ? `，保存于 ${formatDraftSavedTime(feishuDraftAutosave.savedAt)}` : ''}` : null}
                      {feishuDraftAutosave.status === 'error' ? '草稿保存失败，请检查提示后重试。' : null}
                      {feishuDraftAutosave.status === 'idle' ? '开始填写后，系统每 10 秒自动保存草稿。' : null}
                    </p>
                  ) : null}
                  <div className="feishu-connection-actions">
                    <Button disabled={isSaving} icon={<Save size={14} />} type="submit" variant="primary">
                      {creatingFeishuConnection ? '验证并继续配置' : '验证并保存连接'}
                    </Button>
                  </div>
                  </form>
                </Panel>

                {selectedFeishuConnection ? <>
                <Panel title="2. 审批字段匹配" titleHint="从当前飞书审批定义中选择控件，流程调整后可刷新并重新匹配。">
                  <div className="feishu-option-source">
                    <span>{feishuApprovalOptionsLoading
                      ? '正在从飞书读取审批定义…'
                      : `已从飞书读取 ${feishuApprovalControls.length} 个审批控件`}</span>
                    <Button disabled={feishuApprovalOptionsLoading || isSaving} onClick={() => void loadFeishuApprovalOptions(selectedFeishuConnectionId)}>
                      刷新飞书选项
                    </Button>
                  </div>
                  <div className="feishu-field-grid">
                    {([
                      ['company', '公司主体控件'],
                      ['stampTypes', '印章类型控件'],
                      ['reason', '用印事由控件'],
                      ['attachments', '附件控件'],
                      ['title', '用印标题控件（可选）'],
                    ] as const).map(([key, label]) => (
                      <SelectField
                        ariaLabel={label}
                        emptyLabel={key === 'title' ? '不匹配用印标题' : '请选择飞书控件'}
                        key={key}
                        label={label}
                        options={feishuApprovalControls.map((control) => ({ value: control.id, label: control.name || control.id }))}
                        sortOptions={false}
                        value={feishuFields[key] ?? ''}
                        onChange={(value) => setFeishuFields((current) => ({ ...current, [key]: value }))}
                      />
                    ))}
                  </div>
                </Panel>

                <Panel title="3. 公司主体匹配" titleHint="飞书公司主体选项对应 Seal 印章文件夹；名称直接采用飞书选项，不再重复填写。">
                  <p className="muted">{feishuCompanyControl
                    ? `已读取“${feishuCompanyControl.name || feishuCompanyControl.id}”的 ${feishuCompanyOptions.length} 个公司主体选项`
                    : '当前公司主体控件没有可用飞书选项，请先在第 2 步选择控件。'}</p>
                  <div className="archive-table-wrap table-viewport">
                    <table className="archive-table feishu-mapping-table">
                      <thead><tr><th>飞书公司主体</th><th>Seal 公司文件夹</th><th>操作</th></tr></thead>
                      <tbody>
                        {feishuCompanyRows.map((row) => {
                          const currentOption = feishuCompanyOptions.find((option) => option.id === row.optionId)
                          const optionChoices = currentOption || !row.optionId
                            ? feishuCompanyOptions
                            : [...feishuCompanyOptions, { id: row.optionId, label: `${row.companyName || row.optionId}（飞书已移除）` }]
                          return <tr key={row.rowId}>
                            <td><ChoiceSelectControl ariaLabel="飞书公司主体" label="飞书公司主体" selectedValues={row.optionId ? [row.optionId] : []} onSelectedValuesChange={(values) => {
                              const previous = row.optionId
                              const next = values[0] ?? ''
                              const companyName = feishuCompanyOptions.find((option) => option.id === next)?.label ?? ''
                              setFeishuStampRows((current) => current.map((item) => item.companyOptionId === previous ? { ...item, companyOptionId: next } : item))
                              setFeishuCompanyRows((current) => current.map((item) => item.rowId === row.rowId ? { ...item, optionId: next, companyName } : item))
                            }} options={optionChoices.map((option) => ({ value: option.id, label: option.label }))} allLabel="请选择" sortOptions={false} /></td>
                            <td><ChoiceSelectControl ariaLabel="Seal 公司文件夹" label="Seal 公司文件夹" selectedValues={row.folderId ? [row.folderId] : []} onSelectedValuesChange={(values) => setFeishuCompanyRows((current) => current.map((item) => item.rowId === row.rowId ? { ...item, folderId: values[0] ?? '' } : item))} options={assetFolders.map((folder) => ({ value: folder.id, label: folder.name }))} allLabel="请选择" sortOptions={false} /></td>
                            <td><TextAction danger disabled={isSaving} onClick={() => {
                              setFeishuCompanyRows((current) => current.filter((item) => item.rowId !== row.rowId))
                              setFeishuStampRows((current) => current.filter((item) => item.companyOptionId !== row.optionId))
                            }}>删除</TextAction></td>
                          </tr>
                        })}
                      </tbody>
                    </table>
                  </div>
                  <Button disabled={isSaving || feishuCompanyOptions.length === 0} icon={<Plus size={14} />} onClick={() => setFeishuCompanyRows((current) => {
                    const option = feishuCompanyOptions.find((candidate) => !current.some((row) => row.optionId === candidate.id)) ?? feishuCompanyOptions[0]
                    return [...current, { rowId: mappingRowId(), optionId: option?.id ?? '', companyName: option?.label ?? '', folderId: assetFolders[0]?.id ?? '' }]
                  })}>添加公司主体</Button>
                </Panel>

                <Panel title="4. 公司 × 印章匹配" titleHint="飞书印章选项从当前审批定义实时读取，不再手填选项 ID。">
                  <div className="feishu-option-source">
                    <span>{feishuApprovalOptionsLoading
                      ? '正在从飞书读取审批选项…'
                      : feishuStampControl
                        ? `已读取“${feishuStampControl.name || feishuStampControl.id}”的 ${feishuStampOptions.length} 个选项`
                        : '当前印章类型控件没有可用飞书选项，请先检查第 2 步的控件 ID。'}</span>
                  </div>
                  <div className="archive-table-wrap table-viewport">
                    <table className="archive-table feishu-mapping-table">
                      <thead><tr><th>公司主体</th><th>飞书印章选项</th><th>Seal 印章</th><th>操作</th></tr></thead>
                      <tbody>
                        {feishuStampRows.map((row) => {
                          const company = feishuCompanyRows.find((item) => item.optionId === row.companyOptionId)
                          const availableStamps = stampLibraryAssets.filter((asset) => asset.enabled && asset.folderId === company?.folderId)
                          const currentOption = electronicStampOptions.find((option) => option.id === row.optionId)
                          const optionChoices = currentOption || !row.optionId
                            ? electronicStampOptions
                            : [...electronicStampOptions, { id: row.optionId, label: `${row.stampName || row.optionId}（飞书已移除）` }]
                          return <tr key={row.rowId}>
                            <td><ChoiceSelectControl ariaLabel="印章所属公司" label="印章所属公司" selectedValues={row.companyOptionId ? [row.companyOptionId] : []} onSelectedValuesChange={(values) => setFeishuStampRows((current) => current.map((item) => item.rowId === row.rowId ? { ...item, companyOptionId: values[0] ?? '', assetId: '' } : item))} options={feishuCompanyRows.filter((item) => item.optionId.trim()).map((item) => ({ value: item.optionId, label: item.companyName || item.optionId }))} allLabel="请选择" sortOptions={false} /></td>
                            <td><ChoiceSelectControl ariaLabel="飞书印章选项" label="飞书印章选项" selectedValues={row.optionId ? [row.optionId] : []} onSelectedValuesChange={(values) => {
                              const optionId = values[0] ?? ''
                              const stampName = electronicStampOptions.find((option) => option.id === optionId)?.label ?? ''
                              setFeishuStampRows((current) => current.map((item) => item.rowId === row.rowId ? { ...item, optionId, stampName } : item))
                            }} options={optionChoices.map((option) => ({ value: option.id, label: option.label }))} allLabel="请选择" sortOptions={false} /></td>
                            <td><ChoiceSelectControl ariaLabel="Seal 印章" label="Seal 印章" selectedValues={row.assetId ? [row.assetId] : []} onSelectedValuesChange={(values) => setFeishuStampRows((current) => current.map((item) => item.rowId === row.rowId ? { ...item, assetId: values[0] ?? '' } : item))} options={availableStamps.map((asset) => ({ value: asset.assetId, label: asset.name }))} allLabel="请选择" sortOptions={false} /></td>
                            <td><TextAction danger disabled={isSaving} onClick={() => setFeishuStampRows((current) => current.filter((item) => item.rowId !== row.rowId))}>删除</TextAction></td>
                          </tr>
                        })}
                      </tbody>
                    </table>
                  </div>
                  <Button disabled={isSaving || feishuCompanyRows.length === 0 || electronicStampOptions.length === 0} icon={<Plus size={14} />} onClick={() => setFeishuStampRows((current) => {
                    const companyOptionId = feishuCompanyRows[0]?.optionId ?? ''
                    const option = electronicStampOptions.find((candidate) => !current.some((item) => item.companyOptionId === companyOptionId && item.optionId === candidate.id)) ?? electronicStampOptions[0]
                    return [...current, {
                      rowId: mappingRowId(), companyOptionId, optionId: option?.id ?? '', stampName: option?.label ?? '', assetId: '',
                    }]
                  })}>添加公司印章</Button>
                </Panel>

                <Panel title="5. 线下用章选项" titleHint="勾选后该连接的选项不会进入 Seal。混选时 Seal 仅处理其余电子用章；线下事项不代表已完成。">
                  {feishuStampControl ? <div className="feishu-field-grid">
                    {feishuStampOptions.map((option) => <CheckboxField
                      checked={ignoredStampOptionIds.includes(option.id)}
                      disabled={isSaving}
                      key={option.id}
                      label={option.label}
                      onCheckedChange={(checked) => {
                        setIgnoredStampOptionIds((current) => checked
                          ? Array.from(new Set([...current, option.id]))
                          : current.filter((optionId) => optionId !== option.id))
                        if (checked) {
                          setFeishuStampRows((current) => current.filter((row) => row.optionId !== option.id))
                        }
                      }}
                    />)}
                  </div> : <p className="muted">请先在第 2 步选择印章类型控件并刷新飞书选项。</p>}
                </Panel>

                <Panel title="6. 账号绑定纠错（管理员）" titleHint="用户默认通过飞书授权页面自助绑定；这里只用于管理员纠错或特殊情况兜底。">
                  <div className="archive-table-wrap table-viewport">
                    <table className="archive-table feishu-mapping-table">
                      <thead><tr><th>飞书连接</th><th>飞书用户</th><th>飞书用户 ID</th><th>Trada 用户</th><th>操作</th></tr></thead>
                      <tbody>
                        {feishuAdmin.identityLinks.filter((link) => link.connectionId === selectedFeishuConnectionId).map((link) => {
                          const connection = feishuAdmin.connections.find((item) => item.id === link.connectionId)
                          const profile = feishuAdmin.profiles.find((item) => item.authUserId === link.authUserId)
                          return <tr key={link.id}>
                            <td>{connection?.name ?? link.connectionId}</td><td>{link.feishuUserName || '未填写'}</td><td>{link.feishuUserId}</td>
                            <td>{profile ? `${profile.displayName}（${profile.username}）` : link.authUserId}</td>
                            <td><TableActions><TextAction onClick={() => setFeishuIdentityForm({ connectionId: link.connectionId, feishuUserId: link.feishuUserId, feishuUserName: link.feishuUserName, authUserId: link.authUserId })}>编辑</TextAction><TextAction danger disabled={isSaving} onClick={() => void removeFeishuIdentity(link.id)}>解除</TextAction></TableActions></td>
                          </tr>
                        })}
                        {feishuAdmin.identityLinks.filter((link) => link.connectionId === selectedFeishuConnectionId).length === 0 ? (
                          <TableEmptyState
                            colSpan={5}
                            message="请优先让用户从 Seal 的“飞书账号”窗口自助绑定；特殊情况可在下方手动纠错。"
                            title="当前连接暂无绑定"
                          />
                        ) : null}
                      </tbody>
                    </table>
                  </div>
                  <div className="feishu-identity-form">
                    <DisplayField label="当前飞书连接" value={selectedFeishuConnection?.name ?? selectedFeishuConnectionId} />
                    <Field label="飞书用户 ID" value={feishuIdentityForm.feishuUserId} onChange={(feishuUserId) => setFeishuIdentityForm((current) => ({ ...current, feishuUserId }))} />
                    <Field label="飞书用户名称" value={feishuIdentityForm.feishuUserName} onChange={(feishuUserName) => setFeishuIdentityForm((current) => ({ ...current, feishuUserName }))} />
                    <SelectField ariaLabel="Trada 用户" emptyLabel="请选择" label="Trada 用户" options={feishuAdmin.profiles.map((profile) => ({ value: profile.authUserId, label: `${profile.displayName}（${profile.username}）${profile.status !== 'active' ? '，已停用' : !profile.feishuCaseEligible ? '，缺少用印权限' : ''}`, disabled: !profile.feishuCaseEligible }))} sortOptions={false} value={feishuIdentityForm.authUserId} onChange={(authUserId) => setFeishuIdentityForm((current) => ({ ...current, authUserId }))} />
                    <Button disabled={isSaving || !feishuIdentityForm.connectionId || !feishuIdentityForm.feishuUserId || !feishuAdmin.profiles.some((profile) => profile.authUserId === feishuIdentityForm.authUserId && profile.feishuCaseEligible)} icon={<Link2 size={14} />} variant="primary" onClick={() => void saveCurrentFeishuIdentity()}>保存用户匹配</Button>
                  </div>
                </Panel>
                </> : <EmptyState title="先验证基础连接" message="验证成功后，弹窗会继续显示附件等审批字段、公司印章和用户 ID 匹配设置。" />}
                  </div>
                  <ModalActions align="end" className="feishu-config-modal__actions">
                    <Button disabled={isSaving} onClick={() => void closeFeishuConnectionConfig()}>关闭</Button>
                    {selectedFeishuConnection ? (
                      <Button disabled={isSaving} icon={<Save size={14} />} variant="primary" onClick={() => void saveCurrentFeishuMapping()}>
                        保存字段及印章映射
                      </Button>
                    ) : null}
                  </ModalActions>
                </Modal>
              </>
            )}
          </section>
  )
}

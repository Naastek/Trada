import type { ReactNode } from 'react'
import { CheckboxField } from '@trada/ui/checkbox'
import { Button } from '@trada/ui/controls'
import { FileInput, FilterGrid, SearchField, SelectField, Field as TextField } from '@trada/ui/form'
import type { ToastTone } from '@trada/ui/toast'
import { Pencil, Plus, Trash2 } from 'lucide-react'
import { getSigningPresetDefaultLayers } from '../../../shared/signingLayers'
import type { BootstrapPayload, SigningPresetKind } from '../../../shared/types'
import { sideLabel, signingKindLabel, type SettingsPanel } from '../../workspaceModel'
import { canManageSigningPreset, isAdminUser } from './settingsPermissions'
import { filterAndSortSettingsRecords } from './settingsTableControls'
import { SettingsWorkspacePage } from './SettingsWorkspacePage'
import { SigningPresetDefaultsEditor } from './SigningPresetDefaultsEditor'
import { SigningPresetDocumentPreview } from './SigningPresetDocumentPreview'
import { signingPresetOwnerLabel } from './signingPresetPreviewModel'
import { useSettingsWorkspace } from './useSettingsWorkspace'

export function SettingsWorkspace({
  actions,
  activePanel = 'signingPresets',
  bootstrap,
  onBootstrapChange,
  onToast,
}: {
  actions?: ReactNode
  activePanel?: SettingsPanel
  onNavigate?: (panel: SettingsPanel) => void
  bootstrap: BootstrapPayload
  onBootstrapChange: (bootstrap: BootstrapPayload) => void
  onToast: (text: string, tone?: ToastTone) => void
}) {
  const {
    visibleSigningPresets,
    signingQuery,
    signingSort,
    signingPresetSearchText,
    signingPresetSortValue,
    signingUsers,
    previewReadOnly,
    editSigningPreset,
    setDefaultSigningPreset,
    deleteSigningPreset,
    isEditingCurrentPanel,
    setSigningQuery,
    toggleSigningSort,
    canWriteSigningPresets,
    signingEditorOpen,
    resetForms,
    setSigningEditorOpen,
    signingEditorRef,
    signingPresetForm,
    setSigningPresetForm,
    signingOwnerOptions,
    signingFile,
    readSigningFile,
    signingPresetPreviewDraft,
    signingPreviewSelection,
    updateSigningPresetDefaultFromPreview,
    setSigningPreviewSelection,
    signingPresetDefaultLayers,
    saveSigningPreset,
    confirmDialog,
  } = useSettingsWorkspace({ activePanel, bootstrap, onBootstrapChange, onToast })

  const presets = filterAndSortSettingsRecords({
    records: visibleSigningPresets,
    query: signingQuery,
    sort: signingSort,
    searchText: signingPresetSearchText,
    sortValue: signingPresetSortValue,
  })

  return (
    <SettingsWorkspacePage actions={actions} panel={activePanel} title="签章" user={bootstrap.currentUser}>
      <div className="settings-layout">
        <section className="panel settings-list-panel">
          <div className="panel-heading">
            <div className="panel-title-row">
              <h2>签章素材</h2>
              <span className="muted">共 {presets.length} 项</span>
            </div>
            <div className="settings-toolbar">
              <SearchField
                ariaLabel="搜索签章素材"
                placeholder="搜索名称、类型、抬头"
                value={signingQuery}
                onValueChange={setSigningQuery}
              />
              <Button onClick={() => toggleSigningSort('name')} type="button">
                按名称{signingSort?.column === 'name' ? (signingSort.direction === 'ascending' ? ' ↑' : ' ↓') : ''}
              </Button>
              {canWriteSigningPresets ? (
                <Button
                  variant="primary"
                  disabled={previewReadOnly}
                  icon={<Plus aria-hidden="true" size={16} />}
                  onClick={() => {
                    resetForms()
                    setSigningEditorOpen(true)
                  }}
                >
                  新增签章
                </Button>
              ) : null}
            </div>
          </div>

          <div aria-label="签章素材列表" className="signing-preset-list" role="list">
            {presets.map((record) => {
              const ownerLabel = signingPresetOwnerLabel(record, signingUsers, bootstrap.currentUser)
              const serviceCompany = bootstrap.masterData.serviceCompanies.find(
                (company) => company.id === record.serviceCompanyId,
              )
              const meta = [
                signingKindLabel(record.kind),
                record.isDefault ? '默认' : '',
                ownerLabel ? `归属：${ownerLabel}` : '',
                serviceCompany ? `联动：${serviceCompany.shortName || serviceCompany.name}` : '',
                record.kind === 'stamp'
                  ? `用章：${(record.documentSides ?? ['pickup', 'delivery']).map(sideLabel).join('、') || '未启用'}`
                  : '',
              ].filter(Boolean)
              const manageable = canManageSigningPreset(record, bootstrap.currentUser)

              return (
                <article className="signing-preset-item" key={record.id} role="listitem">
                  <img alt={record.name} className="signing-preset-thumb" src={record.imageData} />
                  <div className="signing-preset-item__body">
                    <div className="signing-preset-item__main">
                      <strong>{record.name}</strong>
                      <span>{meta.join(' / ')}</span>
                    </div>
                    <div className="signing-preset-item__actions">
                      {manageable ? (
                        <>
                          <button
                            aria-label={`编辑签章素材 ${record.name}`}
                            className="table-action"
                            disabled={previewReadOnly}
                            onClick={() => editSigningPreset(record)}
                            type="button"
                          >
                            <Pencil aria-hidden="true" size={14} />
                            编辑
                          </button>
                          <button
                            className="table-action"
                            disabled={previewReadOnly || record.isDefault}
                            onClick={() => void setDefaultSigningPreset(record)}
                            type="button"
                          >
                            设为默认
                          </button>
                          <button
                            aria-label={`删除签章素材 ${record.name}`}
                            className="table-action table-action--danger"
                            disabled={previewReadOnly}
                            onClick={() => void deleteSigningPreset(record.id, record.name)}
                            type="button"
                          >
                            <Trash2 aria-hidden="true" size={14} />
                            删除
                          </button>
                        </>
                      ) : (
                        <span className="muted signing-preset-item__readonly">无维护权限</span>
                      )}
                    </div>
                  </div>
                </article>
              )
            })}
          </div>
        </section>

        {canWriteSigningPresets && signingEditorOpen ? (
          <section ref={signingEditorRef} className="panel settings-form-panel settings-form-panel--signing">
            <div className="panel-heading">
              <h2>{isEditingCurrentPanel ? '编辑签章' : '新增签章'}</h2>
            </div>
            <fieldset className="settings-readonly-fieldset" disabled={previewReadOnly}>
              <div className="signing-preset-form">
                <FilterGrid>
                  <SelectField
                    showEmptyOption={false}
                    ariaLabel="素材类型"
                    label="素材类型"
                    options={[
                      { value: 'signature', label: '签名' },
                      { value: 'stamp', label: '图章', disabled: !isAdminUser(bootstrap.currentUser) },
                    ]}
                    sortOptions={false}
                    value={signingPresetForm.kind}
                    onChange={(value) =>
                      setSigningPresetForm((current) => ({
                        ...current,
                        kind: value as SigningPresetKind,
                        userId: value === 'signature' ? current.userId || bootstrap.currentUser.id : '',
                        serviceCompanyId: value === 'stamp' ? current.serviceCompanyId : '',
                        documentSides: ['pickup', 'delivery'],
                        defaultLayers: getSigningPresetDefaultLayers({ kind: value as SigningPresetKind }),
                      }))
                    }
                  />
                  <TextField
                    label="素材名称"
                    value={signingPresetForm.name}
                    onChange={(value) => setSigningPresetForm((current) => ({ ...current, name: value }))}
                  />
                  {signingPresetForm.kind === 'signature' ? (
                    <SelectField
                      showEmptyOption={false}
                      ariaLabel="关联用户"
                      disabled
                      label="关联用户"
                      options={signingOwnerOptions.map((user) => ({ value: user.id, label: user.name || user.username }))}
                      sortOptions={false}
                      value={signingPresetForm.userId || bootstrap.currentUser.id}
                      onChange={(value) => setSigningPresetForm((current) => ({ ...current, userId: value }))}
                    />
                  ) : (
                    <SelectField
                      showEmptyOption={false}
                      ariaLabel="关联抬头"
                      emptyLabel="不联动"
                      label="关联抬头"
                      options={bootstrap.masterData.serviceCompanies.map((company) => ({
                        value: company.id,
                        label: company.shortName || company.name,
                      }))}
                      sortOptions={false}
                      value={signingPresetForm.serviceCompanyId ?? ''}
                      onChange={(value) => setSigningPresetForm((current) => ({ ...current, serviceCompanyId: value }))}
                    />
                  )}
                  <FileInput
                    accept="image/*"
                    file={signingFile}
                    label="图片文件"
                    placeholder="未选择图片"
                    instruction="选择、拖拽或粘贴图片"
                    onFileSelect={(file) => void readSigningFile(file)}
                    onReject={(message) => onToast(message, 'error')}
                  />
                  <CheckboxField
                    checked={Boolean(signingPresetForm.isDefault)}
                    label="设为默认"
                    onCheckedChange={(isDefault) => setSigningPresetForm((current) => ({ ...current, isDefault }))}
                  />
                  {signingPresetForm.imageData ? (
                    <div className="signing-preset-preview">
                      <img alt="签章预览" src={signingPresetForm.imageData} />
                    </div>
                  ) : null}
                  <SigningPresetDocumentPreview
                    draft={signingPresetPreviewDraft}
                    selectedSignatureLayer={signingPreviewSelection}
                    onChangeSignatureLayer={updateSigningPresetDefaultFromPreview}
                    onSelectSignatureLayer={setSigningPreviewSelection}
                  />
                  <SigningPresetDefaultsEditor
                    kind={signingPresetForm.kind}
                    value={signingPresetDefaultLayers}
                    onChange={(defaultLayers) => setSigningPresetForm((current) => ({ ...current, defaultLayers }))}
                  />
                  {signingFile ? <p className="muted">已选择：{signingFile.name}</p> : null}
                </FilterGrid>
              </div>
            </fieldset>
            <div className="form-actions form-actions--sticky">
              <Button
                variant="primary"
                disabled={previewReadOnly || !signingPresetForm.imageData}
                onClick={() => void saveSigningPreset()}
              >
                保存签章
              </Button>
              <Button onClick={resetForms}>{isEditingCurrentPanel ? '取消编辑' : '取消新增'}</Button>
            </div>
          </section>
        ) : null}
      </div>
      {confirmDialog}
    </SettingsWorkspacePage>
  )
}

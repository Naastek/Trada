import { canManageSigningPreset, isAdminUser } from './settingsPermissions'
import { CheckboxField } from "@trada/ui/checkbox"
import { ChoiceSelectControl } from "@trada/ui/choiceSelect"
import { Button } from "@trada/ui/controls"
import { FileInput,FilterGrid,SearchField,SelectField,Field as TextField } from "@trada/ui/form"
import { ScrollArea } from '@trada/ui/scrollArea'
import { ErrorState } from '@trada/ui/states'
import { TableEmptyState } from "@trada/ui/table"
import type { ToastTone } from "@trada/ui/toast"
import { Pencil,Plus,Trash2 } from "lucide-react"
import { Fragment } from "react"
import { getProductInternalName } from "../../../shared/productDisplay"
import { getSigningPresetDefaultLayers } from "../../../shared/signingLayers"
import type { BootstrapPayload,SigningPresetKind } from "../../../shared/types"
import {
folioDisplay,
folioGroupName
} from "../../components/folioCatalog"
import { FolioLegacyCustomerReview } from '../../components/FolioCustomerIdentityStatus'
import { FolioMasterDataActions } from "../../components/FolioMasterDataActions"
import { MasterDataPreferenceControls } from "../../components/MasterDataPreferenceControls"
import { preferenceOptions } from "../../components/preferenceOptions"
import { displayDate,formatCustomerName,settingsPanelLabels,sideLabel,signingKindLabel,type SettingsPanel } from "../../workspaceModel"
import { filterAndSortSettingsRecords } from "./settingsTableControls"
import { contractTypeLabel,recordActionLabel,settingsTableColumns,tableCellClassName,tableColumnClassName } from './settingsTablePresentation'
import { SettingsWorkspacePage } from './SettingsWorkspacePage'
import { SigningPresetDefaultsEditor } from './SigningPresetDefaultsEditor'
import { SigningPresetDocumentPreview } from './SigningPresetDocumentPreview'
import { signingPresetOwnerLabel } from './signingPresetPreviewModel'
import { useSettingsWorkspace } from './useSettingsWorkspace'
export function SettingsWorkspace({
  activePanel, onNavigate,
  bootstrap,
  onBootstrapChange,
  onToast,
}: {
  onNavigate?: (panel: SettingsPanel) => void
  activePanel: SettingsPanel
  bootstrap: BootstrapPayload
  onBootstrapChange: (bootstrap: BootstrapPayload) => void
  onToast: (text: string, tone?: ToastTone) => void
}) {
  const {
    visibleSigningPresets, signingQuery, signingSort, signingPresetSearchText,
    signingPresetSortValue, signingUsers, previewReadOnly, editSigningPreset,
    setDefaultSigningPreset, deleteSigningPreset, recordsForTable, folioOverlay,
    folioCatalog, displayFolioCode, isFolioSourceUnmapped, renderCustomerAssignmentCell,
    renderRecordActions, renderMasterDataVisibilityCell, renderInlineEditRow, renderFavoriteProductCell,
    folioCatalogError, visibleRecords, canWriteActivePanel, setFolioCatalog,
    isEditingCurrentPanel, renderMasterDataFields, saveRecord, setSigningQuery,
    setSigningSort, toggleSigningSort, canWriteSigningPresets, signingEditorOpen,
    resetForms, setSigningEditorOpen, tableQuery, setTableQuery,
    warehouseCustomerFilter, setWarehouseCustomerFilter, tableSort, toggleTableSort,
    activeRecordCount, activeTableEmptyCopy, signingEditorRef, signingPresetForm,
    setSigningPresetForm, signingOwnerOptions, signingFile, readSigningFile,
    signingPresetPreviewDraft, signingPreviewSelection, updateSigningPresetDefaultFromPreview, setSigningPreviewSelection,
    signingPresetDefaultLayers, saveSigningPreset, editingRecord, confirmDialog,
  } = useSettingsWorkspace({ activePanel, bootstrap, onBootstrapChange, onToast })
  function renderSigningPresetCards() {
    const presets = filterAndSortSettingsRecords({
      records: visibleSigningPresets,
      query: signingQuery,
      sort: signingSort,
      searchText: signingPresetSearchText,
      sortValue: signingPresetSortValue,
    })

    return (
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
    )
  }

  function renderRecords() {
    if (activePanel === 'signingPresets') {
      return null
    }

    if (activePanel === 'customers') {
      const columns = settingsTableColumns.customers

      return recordsForTable('customers').map((record) => {
        const pickupServiceCompany = bootstrap.masterData.serviceCompanies.find(
          (company) => company.id === record.pickupServiceCompanyId,
        )
        const deliveryServiceCompany = bootstrap.masterData.serviceCompanies.find(
          (company) => company.id === record.deliveryServiceCompanyId,
        )
        const folio = folioOverlay('customers', record.id)

        return (
          <Fragment key={record.id}>
            <tr>
              <td className={tableCellClassName(columns[0])} data-label="Folio 资料编号">{folioCatalog?.pendingBindings?.some(row => row.sourceRecordId === record.id) ? '关联待完成' : displayFolioCode(folio, isFolioSourceUnmapped(record.id))}</td>
              <td className={tableCellClassName(columns[1])} data-label="主体名称">{folioDisplay(folio?.fields['全名'], record.name)}</td>
              <td className={tableCellClassName(columns[2])} data-label="主体用途">{folio?.kind === 'entities' && (!Array.isArray(folio.fields['主体用途']) || !folio.fields['主体用途'].includes('往来主体')) ? '用途待核对' : folioDisplay(folio?.fields['主体用途'])}</td>
              <td className={tableCellClassName(columns[3])} data-label="简称">{folioDisplay(folio?.fields['简称'], record.shortName)}</td>
              <td className={tableCellClassName(columns[4])} data-label="往来角色">{folio?.kind === 'entities' && (!Array.isArray(folio.fields['往来角色']) || !folio.fields['往来角色'].includes('客户')) ? '缺客户标签' : folioDisplay(folio?.fields['往来角色'])}</td>
              <td className={tableCellClassName(columns[5])} data-label="资料状态">{folioDisplay(folio?.fields['资料状态'])}</td>
              <td className={tableCellClassName(columns[6])} data-label="默认提货抬头">{pickupServiceCompany?.name ?? '/'}</td>
              <td className={tableCellClassName(columns[7])} data-label="默认送货抬头">{deliveryServiceCompany?.name ?? '/'}</td>
              <td className={tableCellClassName(columns[8])} data-label="负责用户">{renderCustomerAssignmentCell(record.id)}</td>
              {renderRecordActions('customers', record, record.name)}
            </tr>
          </Fragment>
        )
      })
    }

    if (activePanel === 'serviceCompanies') {
      const columns = settingsTableColumns.serviceCompanies

      return recordsForTable('serviceCompanies').map((record) => {
        const folio = folioOverlay('serviceCompanies', record.id)
        return (
        <Fragment key={record.id}>
          <tr>
            <td className={tableCellClassName(columns[0])} data-label="Folio 资料编号">{displayFolioCode(folio, isFolioSourceUnmapped(record.id))}</td>
            <td className={tableCellClassName(columns[1])} data-label="全名">{folioDisplay(folio?.fields['全名'], record.name)}</td>
            <td className={tableCellClassName(columns[2])} data-label="简称">{folioDisplay(folio?.fields['简称'], record.shortName)}</td>
            <td className={tableCellClassName(columns[3])} data-label="主体用途">{folioDisplay(folio?.fields['主体用途'])}</td>
            <td className={tableCellClassName(columns[4])} data-label="所属集团">{folioDisplay(folioGroupName(folioCatalog?.records ?? [], folio?.fields['所属集团']))}</td>
            <td className={tableCellClassName(columns[5])} data-label="税号">{folioDisplay(folio?.fields['税号'])}</td>
            <td className={tableCellClassName(columns[6])} data-label="登记地址">{folioDisplay(folio?.fields['登记地址'])}</td>
            <td className={tableCellClassName(columns[7])} data-label="资料状态">{folioDisplay(folio?.fields['资料状态'])}</td>
            <td className={tableCellClassName(columns[8])} data-label="可见用户">{renderMasterDataVisibilityCell('serviceCompanies', record.id)}</td>
            {renderRecordActions('serviceCompanies', record, record.name)}
          </tr>
          {renderInlineEditRow('serviceCompanies', record.id, record.name)}
        </Fragment>
        )
      })
    }

    if (activePanel === 'upstreamCompanies') {
      const columns = settingsTableColumns.upstreamCompanies

      return recordsForTable('upstreamCompanies').map((record) => {
        const folio = folioOverlay('upstreamCompanies', record.id)
        return (
        <Fragment key={record.id}>
          <tr>
            <td className={tableCellClassName(columns[0])} data-label="Folio 资料编号">{displayFolioCode(folio, isFolioSourceUnmapped(record.id))}</td>
            <td className={tableCellClassName(columns[1])} data-label="全名">{folioDisplay(folio?.fields['全名'], record.name)}</td>
            <td className={tableCellClassName(columns[2])} data-label="简称">{folioDisplay(folio?.fields['简称'], record.shortName)}</td>
            <td className={tableCellClassName(columns[3])} data-label="主体用途">{folioDisplay(folio?.fields['主体用途'])}</td>
            <td className={tableCellClassName(columns[4])} data-label="所属集团">{folioDisplay(folioGroupName(folioCatalog?.records ?? [], folio?.fields['所属集团']))}</td>
            <td className={tableCellClassName(columns[5])} data-label="税号">{folioDisplay(folio?.fields['税号'])}</td>
            <td className={tableCellClassName(columns[6])} data-label="登记地址">{folioDisplay(folio?.fields['登记地址'])}</td>
            <td className={tableCellClassName(columns[7])} data-label="资料状态">{folioDisplay(folio?.fields['资料状态'])}</td>
            <td className={tableCellClassName(columns[8])} data-label="往来角色">{folioDisplay(folio?.fields['往来角色'])}</td>{renderRecordActions('upstreamCompanies', record, record.name)}
          </tr>
          {renderInlineEditRow('upstreamCompanies', record.id, record.name)}
        </Fragment>
        )
      })
    }

    if (activePanel === 'products') {
      const columns = settingsTableColumns.products

      return recordsForTable('products').map((record) => {
        const label = getProductInternalName(record)
        const folio = folioOverlay('products', record.id)
        const sku = folio?.kind === 'skus' ? folio : undefined
        const parentIds = sku?.fields['所属产品']
        const parentId = Array.isArray(parentIds) ? parentIds[0] : undefined
        const product = sku
          ? folioCatalog?.records.find((item) => item.id === parentId)
          : folio
        const productName = folioDisplay(product?.fields['产品名称'], record.officialName)
        const brand = folioDisplay(product?.fields['品牌'])
        const specification = folioDisplay((sku ?? product)?.fields['规格名称'], record.specification)
        const status = folioDisplay((sku ?? product)?.fields['资料状态'])

        return (
          <Fragment key={record.id}>
            <tr>
              <td className={tableCellClassName(columns[0])} data-label="Folio 资料编号">{displayFolioCode(sku ?? product, isFolioSourceUnmapped(record.id))}</td>
              <td className={tableCellClassName(columns[1])} data-label="产品名称">{productName}</td>
              <td className={tableCellClassName(columns[2])} data-label="品牌">{brand}</td>
              <td className={tableCellClassName(columns[3])} data-label="规格名称">{specification}</td>
              <td className={tableCellClassName(columns[4])} data-label="资料状态">{status}</td>
              <td className={tableCellClassName(columns[5])} data-label="我的常用">{renderFavoriteProductCell(record.id)}</td>
              {renderRecordActions('products', record, label)}
            </tr>
            {renderInlineEditRow('products', record.id, label)}
          </Fragment>
        )
      })
    }

    if (activePanel === 'warehouses') {
      const columns = settingsTableColumns.warehouses

      return recordsForTable('warehouses').map((record) => {
        const customer = bootstrap.masterData.customers.find((item) => item.id === record.customerId)
        const folio = folioOverlay('warehouses', record.id)
        const warehouseName = folioDisplay(folio?.fields['仓库名称'], record.warehouseName || record.destinationName)

        return (
          <Fragment key={record.id}>
            <tr>
              <td className={tableCellClassName(columns[0])} data-label="Folio 资料编号">{displayFolioCode(folio, isFolioSourceUnmapped(record.id))}</td>
              <td className={tableCellClassName(columns[1])} data-label="仓库名称">{warehouseName}</td>
              <td className={tableCellClassName(columns[2])} data-label="所属集团">{folioDisplay(folioGroupName(folioCatalog?.records ?? [], folio?.fields['所属集团']))}</td>
              <td className={tableCellClassName(columns[3])} data-label="所在地区">{folioDisplay(folio?.fields['所在地区'])}</td>
              <td className={tableCellClassName(columns[4])} data-label="详细地址">{folioDisplay(folio?.fields['详细地址'], record.receiverAddress)}</td>
              <td className={tableCellClassName(columns[5])} data-label="联系人">{folioDisplay(folio?.fields['联系人'], record.receiverName)}</td>
              <td className={tableCellClassName(columns[6])} data-label="联系电话">{folioDisplay(folio?.fields['联系电话'], record.receiverPhone)}</td>
              <td className={tableCellClassName(columns[7])} data-label="资料状态">{folioDisplay(folio?.fields['资料状态'])}</td>
              <td className={tableCellClassName(columns[8])} data-label="服务客户">{formatCustomerName(customer) || '/'}</td>
              {renderRecordActions('warehouses', record, record.destinationName)}
            </tr>
            {renderInlineEditRow('warehouses', record.id, record.destinationName)}
          </Fragment>
        )
      })
    }

    const columns = settingsTableColumns.contracts

    return recordsForTable('contracts').map((record) => {
      const customer = bootstrap.masterData.customers.find((item) => item.id === record.customerId)

      return (
        <Fragment key={record.id}>
          <tr>
            <td className={tableCellClassName(columns[0])} data-label="绑定客户">{formatCustomerName(customer) || '/'}</td>
            <td className={tableCellClassName(columns[1])} data-label="合同编号">{record.contractNumber || '/'}</td>
            <td className={tableCellClassName(columns[2])} data-label="合同类型">{contractTypeLabel(record.contractType)}</td>
            <td className={tableCellClassName(columns[3])} data-label="添加日期">{displayDate(record.addedDate)}</td>
            <td className={tableCellClassName(columns[4])} data-label="说明">{record.description || '/'}</td>
            {renderRecordActions('contracts', record, record.contractNumber)}
          </tr>
          {renderInlineEditRow('contracts', record.id, record.contractNumber)}
        </Fragment>
      )
    })
  }
  return (
    <SettingsWorkspacePage title={settingsPanelLabels[activePanel]} panel={activePanel} user={bootstrap.currentUser} onNavigate={onNavigate}>
      {folioCatalogError ? <ErrorState message={folioCatalogError} /> : null}
      {activePanel === 'customers' ? <FolioLegacyCustomerReview customers={visibleRecords('customers')} catalog={folioCatalog} disabled={previewReadOnly} onReviewed={isAdminUser(bootstrap.currentUser) && canWriteActivePanel ? record => { setFolioCatalog(null); onBootstrapChange({ ...bootstrap, masterData: { ...bootstrap.masterData, customers: bootstrap.masterData.customers.map(item => item.id === record.id ? record : item) } }); onToast('公司主体已确认，后续制单使用所选公司。', 'success') } : undefined} /> : null}
      <div className={activePanel === 'signingPresets' ? 'settings-layout settings-layout--signing' : 'settings-layout settings-layout--single'}>
        {activePanel === 'contracts' && !isEditingCurrentPanel && canWriteActivePanel ? (
          <section className="panel settings-create-panel">
            <div className="panel-heading">
              <h2>新增</h2>
            </div>
            <div className="settings-create-form">
              {renderMasterDataFields()}
              <div className="form-actions">
                <Button disabled={previewReadOnly} variant="primary" onClick={() => void saveRecord(activePanel)}>
                  保存资料
                </Button>
              </div>
            </div>
          </section>
        ) : null}
        <section className="panel settings-table-panel">
          {activePanel === 'signingPresets' ? (
            <div className="settings-table-toolbar">
              <div className="settings-table-toolbar__filters">
                <SearchField ariaLabel="搜索签章素材" placeholder="搜索签章素材" value={signingQuery} onValueChange={setSigningQuery} />
                <ChoiceSelectControl
                  ariaLabel="签章排序字段"
                  label="排序字段"
                  options={[{ value: '名称', label: '名称' }, { value: '归属', label: '归属' }, { value: '类别', label: '类别' }]}
                  selectedValues={signingSort ? [signingSort.column] : []}
                  sortOptions={false}
                  onSelectedValuesChange={(values) => setSigningSort((current) => ({ column: values[0] ?? '名称', direction: current?.column === (values[0] ?? '名称') ? current.direction : 'ascending' }))}
                />
                <Button disabled={!signingSort} onClick={() => signingSort && toggleSigningSort(signingSort.column)}>
                  {signingSort?.direction === 'descending' ? '降序' : '升序'}
                </Button>
              </div>
              {canWriteSigningPresets ? <Button disabled={previewReadOnly || signingEditorOpen} icon={<Plus size={16} />} variant="primary" onClick={() => { resetForms(); setSigningEditorOpen(true) }}>新增签章</Button> : null}
            </div>
          ) : (
            <div className="settings-table-toolbar">
              <div className="settings-table-toolbar__filters">
                <SearchField ariaLabel={`搜索${recordActionLabel(activePanel)}`} placeholder={`搜索${recordActionLabel(activePanel)}`} value={tableQuery} onValueChange={setTableQuery} />
                {activePanel === 'warehouses' ? (
                  <ChoiceSelectControl
                    ariaLabel="筛选客户"
                    label="客户"
                    options={bootstrap.masterData.customers.map((customer) => ({ value: customer.id, label: formatCustomerName(customer) }))}
                    selectedValues={warehouseCustomerFilter ? [warehouseCustomerFilter] : []}
                    sortOptions={false}
                    onSelectedValuesChange={(values) => setWarehouseCustomerFilter(values[0] ?? '')}
                  />
                ) : null}
              </div>
              <div className="settings-table-toolbar__actions">
                {activePanel !== 'contracts' ? (
                  <FolioMasterDataActions disabled={previewReadOnly} resource={activePanel} selection={!previewReadOnly && canWriteActivePanel && (!(['customers', 'serviceCompanies'].includes(activePanel)) || isAdminUser(bootstrap.currentUser)) ? { bootstrap, onSaved: onBootstrapChange } : undefined} />
                ) : null}
                <MasterDataPreferenceControls resource={activePanel} options={preferenceOptions(activePanel, bootstrap.masterData, folioCatalog)} />
              </div>
            </div>
          )}
          {activePanel === 'signingPresets' ? (
            renderSigningPresetCards()
          ) : (
            <ScrollArea className="trada-table-scroll-area" viewportClassName="table-viewport settings-table-viewport" >
              <table className={`data-table settings-data-table settings-data-table--${activePanel}`}>
                <colgroup>
                  {settingsTableColumns[activePanel].map((column) => (
                    <col className={tableColumnClassName('settings-data-table', column)} key={column.label} />
                  ))}
                </colgroup>
                <thead>
                  <tr>
                    {settingsTableColumns[activePanel].map((column) => {
                      const sorted = tableSort?.column === column.label
                      const direction = sorted ? tableSort.direction : undefined
                      return (
                        <th aria-sort={direction} key={column.label}>
                          {column.kind === 'actions' ? column.label : (
                            <button
                              aria-label={`按${column.label}${direction === 'ascending' ? '降序' : '升序'}排列`}
                              className="settings-table-sort-button"
                              type="button"
                              onClick={() => toggleTableSort(column)}
                            >
                              <span>{column.label}</span>
                              <span aria-hidden="true" className="settings-table-sort-button__indicator">
                                {direction === 'ascending' ? '↑' : direction === 'descending' ? '↓' : '↕'}
                              </span>
                            </button>
                          )}
                        </th>
                      )
                    })}
                  </tr>
                </thead>
                <tbody>
                  {activeRecordCount === 0 && activeTableEmptyCopy ? (
                    <TableEmptyState colSpan={settingsTableColumns[activePanel].length} {...activeTableEmptyCopy} />
                  ) : renderRecords()}
                </tbody>
              </table>
            </ScrollArea>
          )}
        </section>
        {activePanel === 'signingPresets' && canWriteSigningPresets && signingEditorOpen ? (
        <section ref={signingEditorRef} className="panel settings-form-panel settings-form-panel--signing">
          <div className="panel-heading">
            <h2>{isEditingCurrentPanel ? '编辑签章' : '新增签章'}</h2>
          </div>
          <fieldset className="settings-readonly-fieldset" disabled={previewReadOnly}>
          <div className="signing-preset-form"><FilterGrid>
              <SelectField
                ariaLabel="素材类型"
                label="素材类型"
                options={[{ value: 'signature', label: '签名' }, { value: 'stamp', label: '图章', disabled: !isAdminUser(bootstrap.currentUser) }]}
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
                  ariaLabel="关联抬头"
                  emptyLabel="不联动"
                  label="关联抬头"
                  options={bootstrap.masterData.serviceCompanies.map((company) => ({ value: company.id, label: company.shortName || company.name }))}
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
              <SigningPresetDefaultsEditor kind={signingPresetForm.kind} value={signingPresetDefaultLayers}
                onChange={(defaultLayers) => setSigningPresetForm((current) => ({ ...current, defaultLayers }))} />
              {signingFile ? <p className="muted">已选择：{signingFile.name}</p> : null}
          </FilterGrid></div>
          </fieldset>
          <div className="form-actions form-actions--sticky">
            <Button
              variant="primary"
              disabled={previewReadOnly || !signingPresetForm.imageData}
              onClick={() => void saveSigningPreset()}
            >
              保存签章
            </Button>
              <Button onClick={resetForms}>
                {isEditingCurrentPanel ? '取消编辑' : '取消新增'}
              </Button>
          </div>
        </section>
        ) : null}
      </div>
      {activePanel === 'customers' && editingRecord?.resource === 'customers' ? (() => { const record = bootstrap.masterData.customers.find(row => row.id === editingRecord.id); return record ? renderInlineEditRow('customers', record.id, record.name) : null })() : null}
      {confirmDialog}
    </SettingsWorkspacePage>
  )
}

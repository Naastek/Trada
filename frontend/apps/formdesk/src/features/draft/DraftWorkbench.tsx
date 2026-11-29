import { receivingFeedback } from './receivingFeedback'
import { useMasterDataPreferences, isPreferenceVisible, localPreferenceKeys } from '../../components/masterDataPreferences'
import { CheckboxField } from "@trada/ui/checkbox"
import { ChoiceSelectControl } from "@trada/ui/choiceSelect"
import { Button, CopyButton } from "@trada/ui/controls"
import { FloatingPopover } from "@trada/ui/floating"
import { FieldFrame,FileInput,FilterGrid,SelectField,TextAreaControl,Field as TextField } from "@trada/ui/form"
import { Stack } from "@trada/ui/layout"
import { ScrollArea } from '@trada/ui/scrollArea'
import { EmptyState, ErrorState, MicroStatus } from "@trada/ui/states"
import { HelpTip,Modal,ModalActions,Page,Panel } from "@trada/ui/surfaces"
import type { ToastTone } from "@trada/ui/toast"
import { AlertCircle,CheckCircle2,ChevronDown,Download,FileText,Minus,Plus,Signature,Trash2,X } from "lucide-react"
import { useState,type ReactNode } from "react"
import { FolioRecordEditorModal,type FolioRecord } from "../../../../../integrations/folioCatalog"
import { createEmptyLineItem } from "../../../shared/draftModel"
import type { BootstrapPayload,DraftFormValues,ResolvedDocumentDraft,SignatureLayerState } from "../../../shared/types"
import { clearCachedBootstrap,fetchBootstrapWithCache } from "../../api/client"
import { DocumentPreview } from "../../components/DocumentPreview"
import { PreviewReturnScope } from "../../components/PreviewReturnScope"
import { formatCustomerName,sideLabel,signingKindLabel,type DocumentSide } from "../../workspaceModel"
import { ArrivalDateField } from "./ArrivalDateField"
import {
CARGO_RAW_INPUT_TEMPLATE,
RAW_INPUT_EXAMPLE_PLACEHOLDER,
RAW_INPUT_TEMPLATES,
rawInputTextForCopy,
VEHICLE_RAW_INPUT_TEMPLATE
} from "./rawInput"

function RecognitionRawInputBox({
  label,
  ariaLabel,
  copyAriaLabel,
  className,
  placeholder,
  readOnly,
  template,
  value,
  onChange,
  onCopied,
  onCopyError,
}: {
  label: string
  ariaLabel: string
  copyAriaLabel: string
  className: string
  placeholder: string
  readOnly: boolean
  template: string
  value: string
  onChange: (value: string) => void
  onCopied: () => void
  onCopyError: () => void
}) {
  return (
    <div className="recognition-cargo-input">
      <div className="recognition-cargo-input__header">
        <span>{label}</span>
        {readOnly ? null : (
          <CopyButton
            aria-label={copyAriaLabel}
            className="recognition-cargo-input__copy"
            copiedLabel="已复制"
            getValue={() => rawInputTextForCopy(value, template)}
            label="复制模板"
            onCopied={onCopied}
            onCopyError={onCopyError}
          />
        )}
      </div>
      <TextAreaControl
        aria-label={ariaLabel}
        className={className}
        placeholder={placeholder}
        readOnly={readOnly}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </div>
  )
}

type QuickCreateEntityTarget = 'pickupServiceCompany' | 'deliveryServiceCompany' | 'upstreamCompany' | 'customer'

const QUICK_CREATE_ENTITY_INITIAL_FIELDS: Record<QuickCreateEntityTarget, Record<string, unknown>> = {
  pickupServiceCompany: { 主体用途: ['我方主体'] },
  deliveryServiceCompany: { 主体用途: ['我方主体'] },
  upstreamCompany: { 主体用途: ['往来主体'], 往来角色: ['供应商'] },
  customer: { 主体用途: ['往来主体'], 往来角色: ['客户'] },
}

import { type DraftInputSessionState } from "./draftSessionStorage"
import { useDraftWorkbench } from './useDraftWorkbench'
export function DraftWorkbench({
  notices,
  bootstrap: liveBootstrap,
  draft,
  draftInputSession,
  resolved: liveResolved,
  signatureLayers,
  onDraftChange,
  onDraftAutoSync,
  onDraftInputSessionChange,
  onBootstrapChange,
  onRefreshBootstrap,
  onDraftReset,
  onRawInputDirtyChange,
  onSignatureLayersChange,
  onToast,
}: {
  notices?: ReactNode
  bootstrap: BootstrapPayload
  draft: DraftFormValues
  draftInputSession?: DraftInputSessionState
  resolved: ResolvedDocumentDraft
  signatureLayers: SignatureLayerState
  onDraftChange: (draft: DraftFormValues) => void
  onDraftAutoSync?: (draft: DraftFormValues) => void
  onDraftInputSessionChange?: (session: DraftInputSessionState) => void
  onBootstrapChange: (bootstrap: BootstrapPayload) => void
  onRefreshBootstrap?: () => Promise<BootstrapPayload | null>
  onDraftReset: () => void
  onRawInputDirtyChange?: (dirty: boolean) => void
  onSignatureLayersChange: (layers: SignatureLayerState) => void
  onToast: (text: string, tone?: ToastTone) => void
}) {
  const preferenceState = useMasterDataPreferences()
  const [quickCreateTarget, setQuickCreateTarget] = useState<QuickCreateEntityTarget | null>(null)
  const {
    confirmDialog, hasLineMissing, isReadOnly, isMultiLineMode, handleMultiLineModeToggle,
    recognitionMode, selectableProductOptions, selectableWarehouseOptions,
    selectFolioProduct, hasMissingField, setProductSelectionScope, productSelectionScope,
    vehicleGroups, expandedLineItems, toggleLineItemExpanded, updateVehicleFields,
    updateLineItem, captureFolioSnapshot,
    commitLineItem, removeCargoFromVehicle,
    addCargoToVehicle, removeVehicle, addVehicle, unrecognizedItems,
    setUnrecognizedItems, isSummaryOpen,
    missingFields, summaryTriggerRef, setSummaryInitialFocus, setIsSummaryOpen,
    isSigningOpen, setIsSigningOpen, canExport, exportBlockers, handleExport,
    summaryInitialFocus, attentionMissingFields, draftCompletionPercent, firstIncompleteField,
    focusFirstIncompleteField, focusIncompleteField, handleRecognitionModeChange, handleRecognize, recognitionAttempted,
    recognitionVehicleGroups, vehicleRawInputs, updateVehicleRawInput, rawInputs,
    updateRawInput, draftInfoPanelClassName, highlightMissing, visibleLocal,
    selectFolioServiceCompany, upstreamCompanyOptions, upstreamCompanySelectValue, selectFolioUpstreamCompany,
    selectableShipFromOptions, selectedShipFromWarehouseId, selectFolioShipFromWarehouse,
    contractRequired, contractOptions, upstreamContracts, updateDraft,
    bootstrap,
    selectFolioCustomer, selectFolioWarehouse, selectFolioVehicleWarehouse, downstreamContracts,
    arrivalOffsetInput, updateArrivalOffsetInput, applyArrivalOffsetDays, arrivalOffsetDays,
    signingTargetSide, setSigningTargetSide, signaturePresets, selectedSignaturePresetId,
    setSelectedSignaturePresetId, addSignatureLayer, stampPresets, selectedStampPresetId,
    setSelectedStampPresetId, selectedSignatureLayer, setSelectedSignatureLayer, removeSignatureLayer,
    selectedLayer, updateSignatureLayer, saveSelectedSignatureLayerAsPresetDefault, resolved,
    uploadingOwnSignature, uploadOwnSignature,
    operatorPhoneDraft, setOperatorPhoneDraft, savingOperatorPhone, saveOperatorPhone,
    activePreviewField, previewFieldOptions, previewFieldValues, setActivePreviewField,
    updatePreviewField, updateSignatureLayerValues,
  } = useDraftWorkbench({ notices, bootstrap: liveBootstrap, draft, draftInputSession, resolved: liveResolved, signatureLayers, onDraftChange, onDraftAutoSync, onDraftInputSessionChange, onBootstrapChange, onDraftReset, onRawInputDirtyChange, onSignatureLayersChange, onToast })

  async function handleQuickCreateSaved(record: FolioRecord) {
    const target = quickCreateTarget
    if (!target) return
    let latest: BootstrapPayload | null = null
    if (onRefreshBootstrap) {
      latest = await onRefreshBootstrap()
    } else {
      clearCachedBootstrap()
      try {
        latest = await fetchBootstrapWithCache()
        onBootstrapChange(latest)
      } catch {
        latest = null
      }
    }
    const sourceBootstrap = latest ?? bootstrap
    if (target === 'pickupServiceCompany' || target === 'deliveryServiceCompany') {
      const field = target === 'pickupServiceCompany' ? 'pickupServiceCompanyId' : 'deliveryServiceCompanyId'
      if (sourceBootstrap.masterData.serviceCompanies.some((company) => company.id === record.id)) {
        await selectFolioServiceCompany(record.id, field, sourceBootstrap)
      }
    } else if (target === 'upstreamCompany') {
      const matched = sourceBootstrap.masterData.upstreamCompanies.find((company) => company.id === record.id)
      const fallbackName = typeof record.fields['全名'] === 'string' ? record.fields['全名'].trim() : ''
      const companyName = matched?.name || fallbackName
      if (companyName) {
        await updateDraft('upstreamCompanyName', companyName, sourceBootstrap)
      }
    } else if (target === 'customer') {
      if (sourceBootstrap.masterData.customers.some((customer) => customer.id === record.id)) {
        await selectFolioCustomer(record.id, sourceBootstrap)
      }
    }
  }
  function renderLineItemsPanel() {
    return (
      <section
        aria-label="产品和运输信息"
        className={hasLineMissing ? 'panel draft-lines-panel panel--needs-attention' : 'panel draft-lines-panel'}
      >
        <div className="panel-heading">
          <h2>产品和运输信息</h2>
          {!isReadOnly ? (
            <Button aria-pressed={isMultiLineMode} icon={<Plus aria-hidden="true" size={14} />} onClick={handleMultiLineModeToggle}>
              {isMultiLineMode ? '关闭多行模式' : '开启多行模式'}
            </Button>
          ) : null}
        </div>
        <div className="line-items__global-controls">
          {recognitionMode === 'single' ? <SelectField showEmptyOption={false} ariaLabel="产品" disabled={isReadOnly} label="产品" options={selectableProductOptions} sortOptions={false} value={draft.productId} onChange={selectFolioProduct} highlight={hasMissingField('产品')} /> : null}
          <Button disabled={isReadOnly} onClick={() => setProductSelectionScope((current) => current === 'favorites' ? 'all' : 'favorites')}>
            {productSelectionScope === 'favorites' ? '显示全部产品' : '仅看常用产品'}
          </Button>
        </div>
        <div className="line-items">
          {vehicleGroups.map((group, vehicleOffset) => {
            const primaryIndex = group.lineIndexes[0] ?? 0
            const primary = draft.lineItems[primaryIndex] ?? createEmptyLineItem()
            const isExpanded = expandedLineItems.has(primaryIndex)
            const vehicleIndex = vehicleOffset + 1
            const quantityLabel = group.lineIndexes.reduce((total, lineIndex) => total + Number.parseFloat((draft.lineItems[lineIndex]?.deliveryQuantity || draft.lineItems[lineIndex]?.pickupQuantity || '0').replace(/[^\d.]/g, '')) || total, 0)

            return (
              <div className={isExpanded ? 'line-item line-item--expanded' : 'line-item'} key={group.key}>
                <div className="line-item__summary line-item__summary--vehicle">
                  <strong>第{vehicleIndex}车</strong>
                  <span>{primary.vehicleNumber || '未填车号'}</span>
                  {recognitionMode === 'multi' ? <span>{primary.receiverWarehouseName || primary.destinationName || '未填送达仓'}</span> : null}
                  <span>{primary.driverName || '未填司机'}</span>
                  <span>{group.lineIndexes.length} 条货物</span>
                  <span>{quantityLabel ? `${quantityLabel} 件` : '件数未填'}</span>
                  <button aria-expanded={isExpanded} aria-label={isExpanded ? `收起第${vehicleIndex}车明细` : `展开第${vehicleIndex}车明细`} className="line-item__toggle" onClick={() => toggleLineItemExpanded(primaryIndex)} type="button">
                    <ChevronDown aria-hidden="true" className="line-item__toggle-icon" size={16} />
                  </button>
                </div>
                {isExpanded ? (
                  <div className="line-item__body">
                    <fieldset className="line-item__section line-item__section--transport">
                      <legend>每车信息（只录一次）</legend>
                      <input aria-label={`第${vehicleIndex}车车号`} placeholder="车号" readOnly={isReadOnly} value={primary.vehicleNumber} onChange={(event) => updateVehicleFields(primaryIndex, 'vehicleNumber', event.target.value)} />
                      <input aria-label={`第${vehicleIndex}车车型`} placeholder="车型" readOnly={isReadOnly} value={primary.vehicleType} onChange={(event) => updateVehicleFields(primaryIndex, 'vehicleType', event.target.value)} />
                      <input aria-label={`第${vehicleIndex}车司机`} placeholder="司机" readOnly={isReadOnly} value={primary.driverName} onChange={(event) => updateVehicleFields(primaryIndex, 'driverName', event.target.value)} />
                      <input aria-label={`第${vehicleIndex}车电话`} placeholder="电话" readOnly={isReadOnly} value={primary.driverPhone} onChange={(event) => updateVehicleFields(primaryIndex, 'driverPhone', event.target.value)} />
                      <input aria-label={`第${vehicleIndex}车身份证`} className="line-item__transport-wide" placeholder="身份证" readOnly={isReadOnly} value={primary.driverIdCard} onChange={(event) => updateVehicleFields(primaryIndex, 'driverIdCard', event.target.value)} />
                      <input aria-label={`第${vehicleIndex}车提货备注`} className="line-item__transport-wide" placeholder="备注" readOnly={isReadOnly} value={primary.pickupNotes} onChange={(event) => updateVehicleFields(primaryIndex, 'pickupNotes', event.target.value)} />
                      {recognitionMode === 'multi' ? <>
                        {(() => {
                          const feedback = receivingFeedback(bootstrap, draft.customerId, primary, false, recognitionAttempted && Boolean(rawInputs[primaryIndex]?.trim() || vehicleRawInputs[primaryIndex]?.trim()))
                          return <>
                            <FieldFrame messageId={`vehicle-receiving-${vehicleIndex}`} description={feedback.description ? <span role="status">{feedback.description}</span> : undefined} error={feedback.error}>
                              <input aria-label={`第${vehicleIndex}车送达仓`} aria-invalid={Boolean(feedback.error) || undefined} aria-describedby={[feedback.description ? `vehicle-receiving-${vehicleIndex}-description` : '', feedback.error ? `vehicle-receiving-${vehicleIndex}-error` : ''].filter(Boolean).join(' ') || undefined} placeholder="送达仓" readOnly={isReadOnly} value={primary.receiverWarehouseName || primary.destinationName || ''} onChange={event => updateVehicleFields(primaryIndex, 'receiverWarehouseName', event.target.value)} />
                            </FieldFrame>
                            {selectableWarehouseOptions.length > 0 ? <SelectField showEmptyOption={false} ariaLabel={`第${vehicleIndex}车选择客户收货仓`} disabled={isReadOnly} emptyLabel="从可用收货仓选择" label="选择收货仓" options={selectableWarehouseOptions} sortOptions={false} value={primary.receiverWarehouseId || ''} onChange={value => selectFolioVehicleWarehouse(primaryIndex, value)} /> : null}
                            {feedback.candidates.length > 1 ? <SelectField showEmptyOption={false} label="确认收货仓库" ariaLabel={`第${vehicleIndex}车确认收货仓库`} value={primary.receiverWarehouseId || ''} options={feedback.candidates.map(row => ({ value: row.id, label: `${row.warehouseName}（${row.receiverAddress || '地址待补'}）` }))} onChange={value => updateVehicleFields(primaryIndex, 'receiverWarehouseId', value)} disabled={isReadOnly} /> : null}
                          </>
                        })()}
                        <input aria-label={`第${vehicleIndex}车收货人`} placeholder="收货人" readOnly={isReadOnly} value={primary.receiverName ?? ''} onChange={(event) => updateVehicleFields(primaryIndex, 'receiverName', event.target.value)} />
                        <input aria-label={`第${vehicleIndex}车收货电话`} placeholder="收货电话" readOnly={isReadOnly} value={primary.receiverPhone ?? ''} onChange={(event) => updateVehicleFields(primaryIndex, 'receiverPhone', event.target.value)} />
                        <input aria-label={`第${vehicleIndex}车客户收货时间`} placeholder="客户收货时间" readOnly={isReadOnly} value={primary.customerReceivingTime ?? ''} onChange={(event) => updateVehicleFields(primaryIndex, 'customerReceivingTime', event.target.value)} />
                        <input aria-label={`第${vehicleIndex}车收货地址`} className="line-item__transport-wide" placeholder="收货地址" readOnly={isReadOnly} value={primary.receiverAddress ?? ''} onChange={(event) => updateVehicleFields(primaryIndex, 'receiverAddress', event.target.value)} />
                        <input aria-label={`第${vehicleIndex}车送货备注`} className="line-item__transport-wide" placeholder="送货备注" readOnly={isReadOnly} value={primary.deliveryNotes ?? ''} onChange={(event) => updateVehicleFields(primaryIndex, 'deliveryNotes', event.target.value)} />
                      </> : null}
                    </fieldset>
                    <div aria-label={`第${vehicleIndex}车货物`} className="cargo-list" role="group">
                      {group.lineIndexes.map((lineIndex, cargoIndex) => {
                        const item = draft.lineItems[lineIndex] ?? createEmptyLineItem()
                        return <div className="cargo-row" key={lineIndex}>
                          <strong>货物 {cargoIndex + 1}</strong>
                          <ChoiceSelectControl showEmptyOption={false} ariaLabel={`第${vehicleIndex}车货物${cargoIndex + 1}产品`} disabled={isReadOnly} label="产品" options={selectableProductOptions} rootClassName="choice-select line-item__choice-select" selectedValues={item.productId ? [item.productId] : []} onSelectedValuesChange={(values) => {
                            const value = values[0] ?? ''
                            const next = updateLineItem(lineIndex, 'productId', value)
                            if (next) void captureFolioSnapshot('products', value, next)
                          }} sortOptions={false} triggerClassName="choice-select-trigger line-item__choice-trigger" />
                          <input aria-label={`第${vehicleIndex}车货物${cargoIndex + 1}提货件数`} placeholder="提货件数" readOnly={isReadOnly} title="提货件数" value={item.pickupQuantity} onChange={(event) => updateLineItem(lineIndex, 'pickupQuantity', event.target.value)} />
                          <input aria-label={`第${vehicleIndex}车货物${cargoIndex + 1}送货件数`} placeholder="送货件数" readOnly={isReadOnly} title="送货件数" value={item.deliveryQuantity} onBlur={() => commitLineItem(lineIndex, 'deliveryQuantity')} onChange={(event) => updateLineItem(lineIndex, 'deliveryQuantity', event.target.value)} />
                          <input aria-label={`第${vehicleIndex}车货物${cargoIndex + 1}提货吨数`} placeholder="提货吨数" readOnly={isReadOnly} title="提货吨数" value={item.pickupTonnage} onChange={(event) => updateLineItem(lineIndex, 'pickupTonnage', event.target.value)} />
                          <input aria-label={`第${vehicleIndex}车货物${cargoIndex + 1}送货吨数`} placeholder="送货吨数" readOnly={isReadOnly} title="送货吨数" value={item.deliveryTonnage} onBlur={() => commitLineItem(lineIndex, 'deliveryTonnage')} onChange={(event) => updateLineItem(lineIndex, 'deliveryTonnage', event.target.value)} />
                          <TextAreaControl aria-label={`第${vehicleIndex}车货物${cargoIndex + 1}批次`} rootClassName="line-item__batch-scroll-area" className="line-item__batch-input" placeholder="批次" readOnly={isReadOnly} rows={1} value={item.batch} onChange={(event) => updateLineItem(lineIndex, 'batch', event.target.value)} />
                          <Button
                            aria-label="删除货物"
                            className="cargo-row__remove"
                            disabled={group.lineIndexes.length <= 1}
                            icon={<X aria-hidden="true" size={14} />}
                            title="删除货物"
                            variant="danger-subtle"
                            onClick={() => removeCargoFromVehicle(group.key, lineIndex)}
                          >
                            {null}
                          </Button>
                        </div>
                      })}
                      {!isReadOnly ? (
                        <Button icon={<Plus aria-hidden="true" size={14} />} onClick={() => addCargoToVehicle(group.key)}>
                          添加货物
                        </Button>
                      ) : null}
                    </div>
                    {recognitionMode === 'multi' ? <Button variant="danger-subtle" className="line-item__remove-vehicle" icon={<Trash2 aria-hidden="true" size={14} />} onClick={() => removeVehicle(group.key)}>删除车辆</Button> : null}
                  </div>
                ) : null}
              </div>
            )
          })}
        </div>
        {recognitionMode === 'multi' ? <Button icon={<Plus aria-hidden="true" size={14} />} onClick={addVehicle}>添加车辆</Button> : null}
      </section>
    )
  }

  return (
    <Page title="制单台" className="workspace--draft">
      {confirmDialog}
      {Object.values(bootstrap.customerHeaderDefaults?.[draft.customerId] ?? {}).some(id => id && (!bootstrap.masterData.serviceCompanies.some(row => row.id === id) || !isPreferenceVisible(preferenceState.hiddenKeys, 'serviceCompanies', preferenceState.options?.serviceCompanies.find(option => option.keys.includes(`local:${id}`))?.keys ?? localPreferenceKeys(id)))) ? <ErrorState message="此客户的个人默认抬头已隐藏、归档或失效。请在个人偏好恢复显示或重新选择；当前草稿保持原样。" /> : null}
      <Modal
        className="unrecognized-info-dialog"
        open={unrecognizedItems.length > 0}
        title="未识别信息"
        onClose={() => setUnrecognizedItems([])}
      >
        <p className="summary-copy">以下内容没有匹配到资料或格式，请确认后手动补全。</p>
        <ScrollArea viewportClassName="unrecognized-info-dialog__viewport"><ul className="unrecognized-info-dialog__list">
          {unrecognizedItems.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul></ScrollArea>
        <ModalActions>
          <Button variant="primary" onClick={() => setUnrecognizedItems([])}>
            知道了
          </Button>
        </ModalActions>
      </Modal>
      <FloatingPopover
        anchorRef={summaryTriggerRef}
        exclusiveGroup="formdesk-draft-tools"
        initialFocus={summaryInitialFocus}
        label="制单完成度"
        open={isSummaryOpen}
        placement="top-end"
        returnFocusRef={summaryTriggerRef}
        role="dialog"
        width={340}
        onClose={() => {
          setIsSummaryOpen(false)
          setSummaryInitialFocus(false)
        }}
      >
        <div className="draft-completion" aria-label="制单完成度">
          <div className="draft-completion__summary">
            <strong>{canExport ? '可导出' : '不可导出'}</strong>
            <span>必填未完成 {missingFields.length} 项</span>
          </div>
          <div className="draft-completion__meter" aria-hidden="true"><span style={{ width: `${draftCompletionPercent}%` }} /></div>
          <Button disabled={!firstIncompleteField} onClick={focusFirstIncompleteField}>定位第一个缺失字段</Button>
          {exportBlockers.map(reason => <p key={reason} role="status">{reason}</p>)}
          {missingFields.length > 0 ? <div aria-label="导出必填项">
            {missingFields.map(field => <Button key={field} onClick={() => focusIncompleteField(field)}>补填{field}</Button>)}
          </div> : null}
          <div aria-label="建议补充（不影响导出）">
            <p>建议补充（不影响导出） {attentionMissingFields.filter(field => !missingFields.includes(field)).length} 项</p>
            {attentionMissingFields.filter(field => !missingFields.includes(field)).map(field =>
              <Button key={field} onClick={() => focusIncompleteField(field)}>补充{field}</Button>)}
          </div>
        </div>
      </FloatingPopover>

      <PreviewReturnScope>
        <div className="draft-top">
          <section className="panel draft-raw-panel">
            <div className="panel-heading">
              <h2>自动识别</h2>
              {!isReadOnly ? (
                <div className="panel-heading__actions">
                  <div className="recognition-mode-switch" role="group" aria-label="识别模式">
                    <button
                      aria-pressed={recognitionMode === 'single'}
                      className={recognitionMode === 'single' ? 'recognition-mode-switch__button recognition-mode-switch__button--active' : 'recognition-mode-switch__button'}
                      onClick={() => handleRecognitionModeChange('single')}
                      type="button"
                    >
                      单车模式
                    </button>
                    <button
                      aria-pressed={recognitionMode === 'multi'}
                      className={recognitionMode === 'multi' ? 'recognition-mode-switch__button recognition-mode-switch__button--active' : 'recognition-mode-switch__button'}
                      onClick={() => handleRecognitionModeChange('multi')}
                      type="button"
                    >
                      多车模式
                    </button>
                  </div>
                  <div className={isMultiLineMode ? 'recognition-action-stack recognition-action-stack--multiline' : 'recognition-action-stack'}>
                    <Button
                      aria-pressed={isMultiLineMode}
                      className="recognition-multiline-toggle"
                      icon={isMultiLineMode
                        ? <Minus aria-hidden="true" size={14} />
                        : <Plus aria-hidden="true" size={14} />}
                      onClick={handleMultiLineModeToggle}
                    >
                      {isMultiLineMode ? '关闭多行模式' : '开启多行模式'}
                    </Button>
                    {isMultiLineMode ? null : (
                      <CopyButton
                        copiedLabel="已复制"
                        getValue={() => RAW_INPUT_TEMPLATES[recognitionMode]}
                        label="复制模板"
                        onCopied={() => onToast('模板已复制。', 'success')}
                        onCopyError={() => onToast('复制失败，请手动复制模板。', 'error')}
                      />
                    )}
                    <Button icon={<FileText aria-hidden="true" size={14} />} onClick={handleRecognize}>
                      识别填入
                    </Button>
                  </div>
                </div>
              ) : null}
            </div>
            <ScrollArea className="multi-recognition-list-scroll-area" viewportClassName="multi-recognition-list" >
              {recognitionVehicleGroups.map((group, vehicleOffset) => {
                const vehicleIndex = vehicleOffset + 1
                const primaryLineIndex = group.lineIndexes[0] ?? 0

                return (
                  <article className="multi-recognition-card" key={group.key}>
                    <div className="multi-recognition-card__header">
                      <strong>第{vehicleIndex}车</strong>
                      <span>{group.isPlaceholder ? '待粘贴车辆信息' : `${group.lineIndexes.length} 条货物`}</span>
                    </div>
                    <ScrollArea className="recognition-cargo-inputs-scroll-area" viewportClassName="recognition-cargo-inputs" >
                      {isMultiLineMode ? (
                        <>
                          <RecognitionRawInputBox
                            key={`${group.key}-vehicle`}
                            ariaLabel={`第${vehicleIndex}车车辆信息原文识别`}
                            className="raw-input multi-recognition-card__input"
                            copyAriaLabel={`复制第${vehicleIndex}车车辆信息模板`}
                            label="车辆信息"
                            placeholder={VEHICLE_RAW_INPUT_TEMPLATE}
                            readOnly={isReadOnly}
                            template={VEHICLE_RAW_INPUT_TEMPLATE}
                            value={vehicleRawInputs[primaryLineIndex] ?? ''}
                            onChange={(value) => updateVehicleRawInput(primaryLineIndex, value)}
                            onCopied={() => onToast('模板已复制。', 'success')}
                            onCopyError={() => onToast('复制失败，请手动复制模板。', 'error')}
                          />
                          {group.lineIndexes.map((lineIndex, cargoIndex) => (
                            <RecognitionRawInputBox
                              key={`${group.key}-${lineIndex}`}
                              ariaLabel={`第${vehicleIndex}车货物${cargoIndex + 1}原文识别`}
                              className="raw-input recognition-cargo-input__textarea"
                              copyAriaLabel={`复制第${vehicleIndex}车货物${cargoIndex + 1}模板`}
                              label={`货物 ${cargoIndex + 1}`}
                              placeholder={CARGO_RAW_INPUT_TEMPLATE}
                              readOnly={isReadOnly}
                              template={CARGO_RAW_INPUT_TEMPLATE}
                              value={rawInputs[lineIndex] ?? ''}
                              onChange={(value) => updateRawInput(lineIndex, value)}
                              onCopied={() => onToast('模板已复制。', 'success')}
                              onCopyError={() => onToast('复制失败，请手动复制模板。', 'error')}
                            />
                          ))}
                        </>
                      ) : (
                        <label className="recognition-cargo-input" key={`${group.key}-${primaryLineIndex}`}>
                          <span>车辆与货物</span>
                          <TextAreaControl
                            aria-label={recognitionMode === 'single' && vehicleIndex === 1
                              ? '原文识别'
                              : `第${vehicleIndex}车原文识别`}
                            className="raw-input multi-recognition-card__input"
                            placeholder={RAW_INPUT_EXAMPLE_PLACEHOLDER}
                            readOnly={isReadOnly}
                            value={rawInputs[primaryLineIndex] ?? ''}
                            onChange={(event) => updateRawInput(primaryLineIndex, event.target.value)}
                          />
                        </label>
                      )}
                    </ScrollArea>
                    {!isReadOnly && isMultiLineMode ? (
                      <Button
                        icon={<Plus aria-hidden="true" size={14} />}
                        onClick={() => addCargoToVehicle(group.key, group.lineIndexes[0])}
                      >
                        添加货物填写框
                      </Button>
                    ) : null}
                  </article>
                )
              })}
            </ScrollArea>
          </section>

          <div className="draft-top__right">
            <section className={draftInfoPanelClassName}>
              <div className="panel-heading">
                <h2>提货单信息</h2>
                {highlightMissing ? (
                  <span className="muted">必填未完成 {missingFields.length} 项</span>
                ) : null}
              </div>
              <div className="draft-document-grid">
              <FilterGrid variant="compact">
                <SelectField showEmptyOption={false} ariaLabel="提货抬头" disabled={isReadOnly} label="提货抬头" options={visibleLocal('serviceCompanies').map((company) => ({ value: company.id, label: company.shortName || company.name }))} sortOptions={false} value={draft.pickupServiceCompanyId || draft.serviceCompanyId} onChange={(value) => selectFolioServiceCompany(value, 'pickupServiceCompanyId')} highlight={hasMissingField('提货抬头')} createAction={!isReadOnly ? { label: '新增我方主体', onSelect: () => setQuickCreateTarget('pickupServiceCompany') } : undefined} />
                <SelectField showEmptyOption={false} ariaLabel="上游公司" disabled={isReadOnly} label="上游公司" options={upstreamCompanyOptions()} sortOptions={false} value={upstreamCompanySelectValue} onChange={selectFolioUpstreamCompany} highlight={hasMissingField('上游公司')} createAction={!isReadOnly ? { label: '新增上游公司', onSelect: () => setQuickCreateTarget('upstreamCompany') } : undefined} />
                <SelectField showEmptyOption={false} ariaLabel={contractRequired ? '合同编号' : '合同编号（选填）'} disabled={isReadOnly} label={contractRequired ? '合同编号' : '合同编号（选填）'} options={contractOptions(upstreamContracts, draft.upstreamContractNumber)} sortOptions={false} value={draft.upstreamContractNumber} onChange={(value) => updateDraft('upstreamContractNumber', value)} highlight={hasMissingField('合同编号')} />
                <TextField label="提货仓" value={draft.pickupWarehouseName} onChange={(value) => updateDraft('pickupWarehouseName', value)} highlight={hasMissingField('提货仓')} readOnly={isReadOnly} />
                {selectableShipFromOptions.length > 0 ? <SelectField showEmptyOption={false} ariaLabel="选择发货大仓" disabled={isReadOnly} emptyLabel="从 Folio 发货大仓选择" label="选择发货大仓" options={selectableShipFromOptions} sortOptions={false} value={selectedShipFromWarehouseId} onChange={selectFolioShipFromWarehouse} /> : null}
                <TextField label="提货日期" type="date" value={draft.pickupDate} onChange={(value) => updateDraft('pickupDate', value)} highlight={hasMissingField('提货日期')} readOnly={isReadOnly} />
                <TextField label="填表日期" type="date" value={draft.fillDate} onChange={(value) => updateDraft('fillDate', value)} highlight={hasMissingField('填表日期')} readOnly={isReadOnly} />
              </FilterGrid>
              </div>
            </section>

            <section className={draftInfoPanelClassName}>
              <div className="panel-heading">
                <h2>送货单信息</h2>
                <HelpTip label="收货匹配说明" content="先粘贴原文并点击“识别填入”（如起止：武汉-南昌），再选择具体客户公司，无需补写完整仓名；系统在该客户可用仓库中匹配收货人、电话和地址。换客户会按原仓名重新匹配，手工填写保留。客户收货时间需从原文识别或手工填写。" />
              </div>
              <div className="draft-document-grid">
              <FilterGrid variant="compact">
                <SelectField showEmptyOption={false} ariaLabel="送货抬头" disabled={isReadOnly} label="送货抬头" options={visibleLocal('serviceCompanies').map((company) => ({ value: company.id, label: company.shortName || company.name }))} sortOptions={false} value={draft.deliveryServiceCompanyId || draft.serviceCompanyId} onChange={(value) => selectFolioServiceCompany(value, 'deliveryServiceCompanyId')} highlight={hasMissingField('送货抬头')} createAction={!isReadOnly ? { label: '新增我方主体', onSelect: () => setQuickCreateTarget('deliveryServiceCompany') } : undefined} />
                <SelectField showEmptyOption={false} ariaLabel="客户" disabled={isReadOnly} label="客户" options={visibleLocal('customers').filter(row => !draft.recognizedGroupName || row.id === draft.customerId || bootstrap.receivingRelations?.some(relation => relation.customerId === row.id && relation.groupNames.includes(draft.recognizedGroupName!))).map(customer => ({ value: customer.id, label: formatCustomerName(customer) }))} sortOptions={false} value={draft.customerId} onChange={selectFolioCustomer} highlight={hasMissingField('客户')} createAction={!isReadOnly ? { label: '新增客户', onSelect: () => setQuickCreateTarget('customer') } : undefined} />
                {draft.recognizedGroupName ? <div><span>已识别集团：{draft.recognizedGroupName}，请确认具体客户公司。</span><Button onClick={() => updateDraft('recognizedGroupName', '')} disabled={isReadOnly}>显示全部客户</Button></div> : null}

                <SelectField showEmptyOption={false} ariaLabel="下游销售合同编号" disabled={isReadOnly} label="下游销售合同编号" options={contractOptions(downstreamContracts, draft.downstreamContractNumber)} sortOptions={false} value={draft.downstreamContractNumber} onChange={(value) => updateDraft('downstreamContractNumber', value)} />
                <TextField label="发货日期" type="date" value={draft.shippingDate} onChange={(value) => updateDraft('shippingDate', value)} highlight={hasMissingField('提货日期')} readOnly={isReadOnly} />
                {(() => {
                  const feedback = receivingFeedback(bootstrap, draft.customerId, draft, false, recognitionAttempted)
                  return <>
                    <TextField label="收货仓" value={draft.receiverWarehouseName || draft.destinationName} onChange={value => updateDraft('receiverWarehouseName', value)} description={feedback.description ? <span role="status">{feedback.description}</span> : undefined} error={feedback.error} highlight={hasMissingField('收货仓')} readOnly={isReadOnly} />
                    {selectableWarehouseOptions.length > 0 ? <SelectField showEmptyOption={false} ariaLabel="选择客户收货仓" disabled={isReadOnly} emptyLabel="从可用收货仓选择" label="选择收货仓" options={selectableWarehouseOptions} sortOptions={false} value={draft.receiverWarehouseId || ''} onChange={selectFolioWarehouse} /> : null}
                    {feedback.candidates.length > 1 ? <SelectField showEmptyOption={false} label="确认收货仓库" ariaLabel="确认收货仓库" value={draft.receiverWarehouseId || ''} options={feedback.candidates.map(row => ({ value: row.id, label: `${row.warehouseName}（${row.receiverAddress || '地址待补'}）` }))} onChange={value => updateDraft('receiverWarehouseId', value)} disabled={isReadOnly} /> : null}
                  </>
                })()}
                <TextField label="收货人" value={draft.receiverName} onChange={(value) => updateDraft('receiverName', value)} highlight={hasMissingField('收货人')} readOnly={isReadOnly} />
                <TextField label="收货电话" value={draft.receiverPhone} onChange={(value) => updateDraft('receiverPhone', value)} highlight={hasMissingField('收货电话')} readOnly={isReadOnly} />
                <ArrivalDateField
                  arrivalDate={draft.arrivalDate}
                  highlight={hasMissingField('到货日期')}
                  offsetDaysText={arrivalOffsetInput}
                  onArrivalDateChange={(value) => updateDraft('arrivalDate', value)}
                  onOffsetDaysChange={updateArrivalOffsetInput}
                  onOffsetStep={(step) => applyArrivalOffsetDays(arrivalOffsetDays + step)}
                  disabled={isReadOnly}
                />
                <TextField label="客户收货时间" value={draft.customerReceivingTime} onChange={(value) => updateDraft('customerReceivingTime', value)} highlight={hasMissingField('客户收货时间')} readOnly={isReadOnly} />
                <TextField label="收货地址" value={draft.receiverAddress} onChange={(value) => updateDraft('receiverAddress', value)} highlight={hasMissingField('收货地址')} readOnly={isReadOnly} />
              </FilterGrid>
              </div>
            </section>

            {renderLineItemsPanel()}
          </div>
        </div>

        <Modal className="draft-signing-modal" mobilePresentation="sheet" open={isSigningOpen} title="签章设置" onClose={() => setIsSigningOpen(false)}>
          <Stack>
            {(() => {
              const ownSignature = signaturePresets.find((preset) => preset.isDefault) ?? signaturePresets[0] ?? null
              const savedPhone = (bootstrap.documentDefaults.operatorPhone ?? '').trim()
              const phoneChanged = operatorPhoneDraft.trim() !== savedPhone
              return (
                <Panel title="个人默认信息" hint={bootstrap.currentUser.name || bootstrap.currentUser.username}>
                  <div className="signing-personal-grid">
                    <div className="signing-phone-row">
                      <TextField
                        label="负责人联系电话"
                        maxLength={40}
                        placeholder="用于提货单底栏"
                        readOnly={isReadOnly}
                        value={operatorPhoneDraft}
                        onChange={setOperatorPhoneDraft}
                      />
                      {!isReadOnly ? (
                        <Button
                          disabled={!phoneChanged || savingOperatorPhone}
                          loading={savingOperatorPhone}
                          variant="primary"
                          onClick={() => void saveOperatorPhone()}
                        >
                          保存
                        </Button>
                      ) : null}
                    </div>
                    <div className="signing-own-signature" aria-label="个人签名">
                      <div className="signing-own-signature__header">
                        <span className="signing-own-signature__label">个人签名</span>
                        <MicroStatus tone={ownSignature ? 'ok' : 'neutral'}>
                          {ownSignature ? '已绑定' : '未绑定'}
                        </MicroStatus>
                      </div>
                      <div className="signing-own-signature__body">
                        <div className="signing-own-signature__thumb">
                          {ownSignature ? (
                            <img alt="" aria-hidden="true" src={ownSignature.imageData} />
                          ) : (
                            <Signature aria-hidden="true" size={18} />
                          )}
                        </div>
                        {!isReadOnly ? (
                          <FileInput
                            accept="image/png,image/jpeg,image/webp"
                            buttonLabel={uploadingOwnSignature ? '上传中…' : ownSignature ? '更换签名' : '上传签名'}
                            className="signing-own-signature__upload"
                            disabled={uploadingOwnSignature}
                            label="上传或更换个人签名"
                            placeholder=""
                            onFileSelect={(file) => void uploadOwnSignature(file)}
                          />
                        ) : null}
                      </div>
                    </div>
                  </div>
                </Panel>
              )
            })()}

            <Panel title="本单用章">
              <div className="signing-stamp-toggles">
                <CheckboxField
                  checked={draft.pickupStampEnabled !== false}
                  disabled={isReadOnly}
                  label="提货单使用主体用章"
                  onCheckedChange={(pickupStampEnabled) => onDraftChange({ ...draft, pickupStampEnabled })}
                />
                <CheckboxField
                  checked={draft.deliveryStampEnabled !== false}
                  disabled={isReadOnly}
                  label="送货单使用主体用章"
                  onCheckedChange={(deliveryStampEnabled) => onDraftChange({ ...draft, deliveryStampEnabled })}
                />
              </div>
            </Panel>

            {!isReadOnly ? (() => {
              const totalLayerCount = signatureLayers.pickup.length + signatureLayers.delivery.length
              return (
                <Panel
                  title="图层微调"
                  actions={<MicroStatus tone="neutral" indicator="none">{totalLayerCount} 个图层</MicroStatus>}
                >
                  <div className="signing-layer-module">
                    <div className="signing-composer">
                      <SelectField
                        showEmptyOption={false}
                        ariaLabel="目标单据"
                        label="目标单据"
                        options={[{ value: 'pickup', label: '提货单' }, { value: 'delivery', label: '送货单' }]}
                        sortOptions={false}
                        value={signingTargetSide}
                        onChange={(value) => setSigningTargetSide(value as DocumentSide)}
                      />
                      <div className="signing-add-group">
                        <SelectField
                          showEmptyOption={false}
                          ariaLabel="签名素材"
                          emptyLabel={signaturePresets.length ? '请选择' : '暂无签名'}
                          label="签名素材"
                          options={signaturePresets.map((preset) => ({ value: preset.id, label: preset.isDefault ? `${preset.name}（默认）` : preset.name }))}
                          sortOptions={false}
                          value={selectedSignaturePresetId}
                          onChange={setSelectedSignaturePresetId}
                        />
                        <Button onClick={() => addSignatureLayer('signature')}>
                          加入签名
                        </Button>
                      </div>
                      <div className="signing-add-group">
                        <SelectField
                          showEmptyOption={false}
                          ariaLabel="图章素材"
                          emptyLabel={stampPresets.length ? '请选择' : '未绑定发货章'}
                          label="发货章素材"
                          options={stampPresets.map((preset) => ({ value: preset.id, label: preset.isDefault ? `${preset.name}（默认）` : preset.name }))}
                          sortOptions={false}
                          value={selectedStampPresetId}
                          onChange={setSelectedStampPresetId}
                        />
                        <Button onClick={() => addSignatureLayer('stamp')}>
                          加入图章
                        </Button>
                      </div>
                    </div>

                    {totalLayerCount > 0 ? (
                      <div className="signing-workspace">
                        <div className="signing-layer-panel">
                          <div className="signing-subpanel-heading">
                            <h3>已添加</h3>
                            <span>{totalLayerCount} 项</span>
                          </div>
                          <div className="signing-layer-list" aria-label="已添加签章">
                            {(['pickup', 'delivery'] as DocumentSide[]).flatMap((side) =>
                              signatureLayers[side].map((layer) => (
                                <div
                                  className={
                                    selectedSignatureLayer?.id === layer.id
                                      ? 'signing-layer-row signing-layer-row--active'
                                      : 'signing-layer-row'
                                  }
                                  key={layer.id}
                                >
                                  <button
                                    className="signing-layer-select"
                                    type="button"
                                    onClick={() => setSelectedSignatureLayer({ side, id: layer.id })}
                                  >
                                    <span>{layer.name}，{sideLabel(side)}</span>
                                    <small>{signingKindLabel(layer.kind)}</small>
                                  </button>
                                  <button
                                    aria-label={`删除签章图层 ${layer.name}`}
                                    className="table-action table-action--danger"
                                    onClick={() => removeSignatureLayer(side, layer.id)}
                                    type="button"
                                  >
                                    <Trash2 aria-hidden="true" size={14} />
                                  </button>
                                </div>
                              )),
                            )}
                          </div>
                        </div>
                        <div className="signing-adjustment-panel">
                          <div className="signing-subpanel-heading">
                            <h3>位置与样式</h3>
                            <span>{selectedLayer ? selectedLayer.name : '未选择'}</span>
                          </div>
                          {selectedLayer && selectedSignatureLayer ? (
                            <div className="signature-adjustments">
                              <TextField
                                label="横向位置"
                                type="number"
                                value={String(selectedLayer.x)}
                                onChange={(value) => updateSignatureLayer('x', value)}
                              />
                              <TextField
                                label="纵向位置"
                                type="number"
                                value={String(selectedLayer.y)}
                                onChange={(value) => updateSignatureLayer('y', value)}
                              />
                              <TextField
                                label="宽度"
                                type="number"
                                value={String(selectedLayer.width)}
                                onChange={(value) => updateSignatureLayer('width', value)}
                              />
                              <TextField
                                label="高度"
                                type="number"
                                value={String(selectedLayer.height)}
                                onChange={(value) => updateSignatureLayer('height', value)}
                              />
                              <TextField
                                label="角度"
                                type="number"
                                value={String(selectedLayer.rotation)}
                                onChange={(value) => updateSignatureLayer('rotation', value)}
                              />
                              <Button
                                className="signature-default-save"
                                onClick={() => void saveSelectedSignatureLayerAsPresetDefault()}
                              >
                                保存为默认参数
                              </Button>
                            </div>
                          ) : (
                            <EmptyState className="muted signing-empty-state" title={null} message="请选择左侧图层" />
                          )}
                        </div>
                      </div>
                    ) : (
                      <EmptyState className="muted signing-empty-state" title={null} message="暂无图层" />
                    )}
                  </div>
                </Panel>
              )
            })() : null}
          </Stack>
        </Modal>

        <section className="draft-preview" aria-label="单据预览">
          <div className="draft-preview__heading">
            <h2>单据预览</h2>
            <span className="muted">
              提货委托书 + {resolved.deliveryDocuments.length > 1 ? `${resolved.deliveryDocuments.length} 张送货单` : '送货单'}
            </span>
          </div>
          <div className="preview-column">
            <DocumentPreview
              draft={resolved}
              readOnly={isReadOnly}
              editableField={activePreviewField}
              fieldOptions={previewFieldOptions}
              fieldValues={previewFieldValues}
              highlightMissing={highlightMissing}
              missingFields={attentionMissingFields}
              requiredMissingFields={missingFields}
              onActivateField={isReadOnly ? () => undefined : setActivePreviewField}
              onChangeField={isReadOnly ? () => undefined : updatePreviewField}
              onChangeSignatureLayer={isReadOnly ? undefined : updateSignatureLayerValues}
              onSelectSignatureLayer={isReadOnly ? () => undefined : setSelectedSignatureLayer}
              selectedSignatureLayer={selectedSignatureLayer}
              zoom="fit"
            />
          </div>
        </section>
      </PreviewReturnScope>
      <div className="draft-delivery-dock" role="group" aria-label="制单工具">
        <div className="draft-delivery-dock__left">
          <div
            className={draftCompletionPercent < 100 ? 'draft-delivery-dock__progress draft-delivery-dock__progress--warn' : 'draft-delivery-dock__progress'}
            aria-hidden="true"
          >
            <span style={{ width: `${draftCompletionPercent}%` }} />
          </div>
          <span className="draft-delivery-dock__status">
            {missingFields.length > 0
              ? `制单完成度 ${draftCompletionPercent}% · 缺 ${missingFields.length} 项必填`
              : canExport
                ? '制单检查全部通过，可直接导出'
                : exportBlockers.length > 0
                  ? `必填已完成 · ${exportBlockers[0]}`
                  : '制单检查全部通过'}
          </span>
        </div>
        <div className="draft-delivery-dock__right">
          {notices}
          <button
            type="button"
            ref={summaryTriggerRef}
            aria-label="制单检查"
            aria-expanded={isSummaryOpen}
            aria-haspopup="dialog"
            className={`draft-dock-action ${missingFields.length > 0 ? 'draft-dock-action--danger' : 'draft-dock-action--ok'}${isSummaryOpen ? ' is-open' : ''}`}
            onClick={() => {
              if (isSummaryOpen) setSummaryInitialFocus(false)
              setIsSummaryOpen(!isSummaryOpen)
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter' || event.key === ' ') setSummaryInitialFocus(true)
            }}
            onPointerDown={() => setSummaryInitialFocus(false)}
          >
            {missingFields.length > 0 ? (
              <>
                <AlertCircle aria-hidden="true" size={15} />
                <span>
                  缺 <span aria-label={`缺少 ${missingFields.length} 项必填信息`} className="draft-dock-action__num" role="status">{missingFields.length}</span> 项
                </span>
              </>
            ) : (
              <>
                <CheckCircle2 aria-hidden="true" size={15} />
                <span>检查通过</span>
              </>
            )}
          </button>
          {!isReadOnly ? (
            <>
              <span className="draft-dock-sep" aria-hidden="true" />
              <button
                type="button"
                className={`draft-dock-action${isSigningOpen ? ' is-open' : ''}`}
                onClick={() => setIsSigningOpen(true)}
              >
                <Signature aria-hidden="true" size={15} />
                <span>签章设置</span>
              </button>
              <Button
                className="draft-dock-primary"
                disabled={!canExport}
                icon={<Download aria-hidden="true" size={15} />}
                variant={canExport ? 'primary' : 'secondary'}
                onClick={() => void handleExport()}
              >
                制单导出
              </Button>
            </>
          ) : null}
        </div>
      </div>
      <FolioRecordEditorModal
        open={quickCreateTarget !== null}
        catalogKey="entities"
        recordId={null}
        initialFields={quickCreateTarget ? QUICK_CREATE_ENTITY_INITIAL_FIELDS[quickCreateTarget] : undefined}
        toastEventName="formdesk:toast"
        onClose={() => setQuickCreateTarget(null)}
        onSaved={(record) => {
          void handleQuickCreateSaved(record)
        }}
      />
    </Page>
  )
}

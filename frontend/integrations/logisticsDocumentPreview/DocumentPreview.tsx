import { renderStaticValue } from './documentPreviewShared'
import { IconButton } from '@trada/ui/controls'
import { Maximize2 } from 'lucide-react'
import { normalizeBatchText } from '@trada/formdesk-domain/intake'
import { DOCUMENT_DETAIL_LINE_COUNT } from '@trada/formdesk-domain/documentLines'
import { EditablePreviewValue, SignatureLayers } from './DocumentPreviewElements'
import { DeliverySheet } from './DeliverySheet'
import { PreviewReadOnlyContext } from './documentPreviewShared'
import { ScrollArea } from '@trada/ui/scrollArea'
import { forwardRef, useState } from 'react'
import { useDocumentPreviewViewport } from './useDocumentPreviewViewport'
import { LoadingState } from '@trada/ui/states'
import { DocumentPreviewDialog } from './DocumentPreviewDialog'
import { usePreviewReturn } from './previewReturnContext'
import type { ResolvedDocumentDraft } from '@trada/formdesk-domain/types'
import {
  FORMAL_SHEET_HEIGHT_PX, FORMAL_SHEET_WIDTH_PX, deliveryPreviewContext, createEmptyResolvedLineItem, displayDate, isPreviewMissing, slash,
  type DocumentPreviewProps, type DocumentSide, type PreviewEditableField,
  type PreviewFieldOption, type PreviewFieldValues, type SignatureLayerSelection,
} from './documentPreviewModel'
export { PREVIEW_CREATE_OPTION } from './documentPreviewModel'
export type { PreviewEditableField, PreviewFieldOption, PreviewFieldValues, PreviewZoom } from './documentPreviewModel'

function PickupSheet({
  draft,
  editableField,
  fieldOptions,
  fieldValues,
  fillDateLabel = '填写日期',
  highlightMissing,
  missingFields,
  requiredMissingFields,
  onActivateField,
  onChangeField,
  onChangeSignatureLayer,
  onOpenExpanded,
  onSelectSignatureLayer,
  selectedSignatureLayer,
}: {
  draft: ResolvedDocumentDraft['pickupDocument']
  editableField: string | null
  fieldOptions: Partial<Record<PreviewEditableField, PreviewFieldOption[]>>
  fieldValues: PreviewFieldValues
  fillDateLabel?: string
  highlightMissing: boolean
  missingFields: string[]
  requiredMissingFields: string[]
  onActivateField: (field: string | null) => void
  onChangeField: (
    field: PreviewEditableField,
    value: string,
    slot?: string,
    interaction?: 'change' | 'commit',
  ) => void | Promise<void>
  onChangeSignatureLayer?: DocumentPreviewProps['onChangeSignatureLayer']
  onOpenExpanded?: () => void
  onSelectSignatureLayer?: (selection: SignatureLayerSelection) => void
  selectedSignatureLayer?: SignatureLayerSelection | null
}) {
  const pickupRows = Array.from(
    { length: DOCUMENT_DETAIL_LINE_COUNT },
    (_, index) => draft.lineItems[index] ?? createEmptyResolvedLineItem(),
  )
  const missingFor = (field: PreviewEditableField, displayValue: string) =>
    isPreviewMissing(field, displayValue, highlightMissing, missingFields, requiredMissingFields)

  return (
    <article
      className="paper-sheet pickup-sheet"
      data-export-sheet="pickup"
      onClick={onOpenExpanded ? (event) => {
        event.currentTarget
          .querySelector<HTMLButtonElement>('.paper-sheet__expand-button')
          ?.focus({ preventScroll: true })
        onActivateField(null)
        onOpenExpanded()
      } : undefined}
    >
      {onOpenExpanded ? (
        <IconButton
          className="paper-sheet__expand-button"
          icon={<Maximize2 aria-hidden="true" size={16} />}
          label="放大提货单预览"
          onClick={(event) => {
            event.stopPropagation()
            onActivateField(null)
            onOpenExpanded()
          }}
        />
      ) : null}
      <header className="pickup-sheet__header">
        <div className="pickup-sheet__service-company">
          {draft.serviceCompanyName.trim() ? <span>{draft.serviceCompanyName}</span> : null}
        </div>
        <h2>提货委托书（汽车自提）</h2>
        <div className="pickup-sheet__company-row">
          <EditablePreviewValue
            displayValue={slash(draft.upstreamCompanyName)}
            editableField={editableField}
            editor="text"
            field="upstreamCompanyName"
            fieldOptions={fieldOptions}
            fieldValues={fieldValues}
            label="上游公司"
            missing={missingFor('upstreamCompanyName', draft.upstreamCompanyName)}
            slot="pickup-upstream-company"
            onActivateField={onActivateField}
            onChangeField={onChangeField}
          />
          <span>：</span>
        </div>
        <p>本公司现委派以下车辆前往贵公司提取货物，请予以办理相关提货手续。</p>
      </header>

      <div className="paper-table-shell pickup-sheet__table-shell">
        <table className="paper-table pickup-sheet__table">
          <colgroup>
            <col className="pickup-sheet__col pickup-sheet__col--seq" />
            <col className="pickup-sheet__col pickup-sheet__col--plate" />
            <col className="pickup-sheet__col pickup-sheet__col--product" />
            <col className="pickup-sheet__col pickup-sheet__col--spec" />
            <col className="pickup-sheet__col pickup-sheet__col--tonnage" />
            <col className="pickup-sheet__col pickup-sheet__col--quantity" />
            <col className="pickup-sheet__col pickup-sheet__col--driver" />
            <col className="pickup-sheet__col pickup-sheet__col--phone" />
            <col className="pickup-sheet__col pickup-sheet__col--id-card" />
            <col className="pickup-sheet__col pickup-sheet__col--warehouse" />
            <col className="pickup-sheet__col pickup-sheet__col--batch" />
            <col className="pickup-sheet__col pickup-sheet__col--notes" />
          </colgroup>
          <thead>
            <tr>
              <th>序号</th>
              <th>汽车号</th>
              <th>产品名称</th>
              <th>规格</th>
              <th>提货吨数</th>
              <th>提货件数</th>
              <th>司机姓名</th>
              <th>司机电话</th>
              <th>司机身份证号码</th>
              <th>提货仓库</th>
              <th>批次</th>
              <th>备注</th>
            </tr>
          </thead>
          <tbody>
            {pickupRows.map((lineItem, index) => {
              const rowLabel = `提货单第${index + 1}行`
              const hasSharedContent = index === 0 || Boolean(lineItem.productId)
              const quantityDisplay =
                lineItem.pickupQuantity.trim() && lineItem.productUnit !== '/'
                  ? `${lineItem.pickupQuantity} ${lineItem.productUnit}`
                  : slash(lineItem.pickupQuantity)

              return (
                <tr key={rowLabel}>
                  <td>{index + 1}</td>
                  <td>
                    <EditablePreviewValue
                      displayValue={hasSharedContent ? slash(lineItem.vehicleNumber) : ''}
                      editorValue={lineItem.vehicleNumber === '/' ? '' : lineItem.vehicleNumber}
                      editableField={editableField}
                      emptyHint="点击填写"
                      editor="text"
                      field="vehicleNumber"
                      fieldOptions={fieldOptions}
                      fieldValues={fieldValues}
                      label={`${rowLabel}车牌号`}
                      missing={index === 0 && missingFor('vehicleNumber', lineItem.vehicleNumber)}
                      slot={`pickup-row-${index + 1}-vehicle-number`}
                      onActivateField={onActivateField}
                      onChangeField={onChangeField}
                    />
                  </td>
                  <td>
                    <EditablePreviewValue
                      displayValue={lineItem.productName === '/' ? '' : lineItem.productName}
                      editorValue={lineItem.productId}
                      editableField={editableField}
                      emptyHint="点击选择"
                      field="productId"
                      fieldOptions={fieldOptions}
                      fieldValues={fieldValues}
                      label={`${rowLabel}产品`}
                      missing={index === 0 && missingFor('productId', lineItem.productName)}
                      slot={`pickup-row-${index + 1}-product`}
                      onActivateField={onActivateField}
                      onChangeField={onChangeField}
                    />
                  </td>
                  <td>{renderStaticValue(lineItem.productSpecification === '/' ? '' : lineItem.productSpecification)}</td>
                  <td>
                    <EditablePreviewValue
                      displayValue={lineItem.pickupTonnage === '/' ? '' : lineItem.pickupTonnage}
                      editorValue={lineItem.pickupTonnage === '/' ? '' : lineItem.pickupTonnage}
                      editableField={editableField}
                      emptyHint="点击填写"
                      editor="text"
                      field="pickupTonnage"
                      fieldOptions={fieldOptions}
                      fieldValues={fieldValues}
                      label={`${rowLabel}提货吨数`}
                      slot={`pickup-row-${index + 1}-tonnage`}
                      onActivateField={onActivateField}
                      onChangeField={onChangeField}
                    />
                  </td>
                  <td>
                    <EditablePreviewValue
                      displayValue={quantityDisplay === '/' ? '' : quantityDisplay}
                      editorValue={lineItem.pickupQuantity === '/' ? '' : lineItem.pickupQuantity}
                      editableField={editableField}
                      emptyHint="点击填写"
                      editor="text"
                      field="pickupQuantity"
                      fieldOptions={fieldOptions}
                      fieldValues={fieldValues}
                      label={`${rowLabel}提货件数`}
                      slot={`pickup-row-${index + 1}-quantity`}
                      onActivateField={onActivateField}
                      onChangeField={onChangeField}
                    />
                  </td>
                  <td>
                    <EditablePreviewValue
                      displayValue={hasSharedContent ? slash(lineItem.driverName) : ''}
                      editorValue={lineItem.driverName === '/' ? '' : lineItem.driverName}
                      editableField={editableField}
                      emptyHint="点击填写"
                      editor="text"
                      field="driverName"
                      fieldOptions={fieldOptions}
                      fieldValues={fieldValues}
                      label={`${rowLabel}司机`}
                      missing={index === 0 && missingFor('driverName', lineItem.driverName)}
                      slot={`pickup-row-${index + 1}-driver`}
                      onActivateField={onActivateField}
                      onChangeField={onChangeField}
                    />
                  </td>
                  <td>{renderStaticValue(hasSharedContent ? slash(lineItem.driverPhone) : '')}</td>
                  <td>{renderStaticValue(hasSharedContent ? slash(lineItem.driverIdCard) : '')}</td>
                  <td>
                    <EditablePreviewValue
                      displayValue={hasSharedContent ? slash(draft.pickupWarehouseName) : ''}
                      editableField={editableField}
                      emptyHint="点击填写"
                      editor="text"
                      field="pickupWarehouseName"
                      fieldOptions={fieldOptions}
                      fieldValues={fieldValues}
                      label={`${rowLabel}提货仓`}
                      missing={index === 0 && missingFor('pickupWarehouseName', draft.pickupWarehouseName)}
                      slot={`pickup-row-${index + 1}-warehouse`}
                      onActivateField={onActivateField}
                      onChangeField={onChangeField}
                    />
                  </td>
                  <td className="paper-cell--batch">
                    <EditablePreviewValue
                      displayValue={hasSharedContent && lineItem.batch !== '/' ? normalizeBatchText(lineItem.batch) : ''}
                      editorValue={lineItem.batch === '/' ? '' : lineItem.batch}
                      editableField={editableField}
                      emptyHint="点击填写"
                      editor="multiline"
                      field="batch"
                      fieldOptions={fieldOptions}
                      fieldValues={fieldValues}
                      label={`${rowLabel}批次`}
                      slot={`pickup-row-${index + 1}-batch`}
                      onActivateField={onActivateField}
                      onChangeField={onChangeField}
                    />
                  </td>
                  <td className="paper-cell--wrap">
                    <EditablePreviewValue
                      displayValue={lineItem.pickupNotes === '/' ? '' : lineItem.pickupNotes}
                      editorValue={lineItem.pickupNotes === '/' ? '' : lineItem.pickupNotes}
                      editableField={editableField}
                      emptyHint="点击填写"
                      editor="text"
                      field="pickupNotes"
                      fieldOptions={fieldOptions}
                      fieldValues={fieldValues}
                      label={`${rowLabel}备注`}
                      slot={`pickup-row-${index + 1}-notes`}
                      onActivateField={onActivateField}
                      onChangeField={onChangeField}
                    />
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      <section className="pickup-sheet__meta-bar">
        <div className="pickup-sheet__meta-item pickup-sheet__meta-item--contract">
          <span>关联上游采购合同编号（{draft.contractRequired ? '必填' : '选填'}）：</span>
          <EditablePreviewValue
            displayValue={slash(draft.contractNumber)}
            editableField={editableField}
            editor="text"
            field="upstreamContractNumber"
            fieldOptions={fieldOptions}
            fieldValues={fieldValues}
            label="上游采购合同编号"
            missing={missingFor('upstreamContractNumber', draft.contractNumber)}
            slot="pickup-contract-number"
            onActivateField={onActivateField}
            onChangeField={onChangeField}
          />
        </div>
        <div className="pickup-sheet__meta-item">
          <span>提货日期：</span>
          <EditablePreviewValue
            displayValue={displayDate(draft.pickupDate)}
            editableField={editableField}
            editor="date"
            field="pickupDate"
            fieldOptions={fieldOptions}
            fieldValues={fieldValues}
            label="提货日期"
            missing={missingFor('pickupDate', draft.pickupDate)}
            slot="pickup-date"
            onActivateField={onActivateField}
            onChangeField={onChangeField}
          />
        </div>
        <div className="pickup-sheet__meta-item">
          <span>{fillDateLabel}：</span>
          <EditablePreviewValue
            displayValue={displayDate(draft.fillDate)}
            editableField={editableField}
            editor="date"
            field="fillDate"
            fieldOptions={fieldOptions}
            fieldValues={fieldValues}
            label={fillDateLabel}
            missing={missingFor('fillDate', draft.fillDate)}
            slot="pickup-fill-date"
            onActivateField={onActivateField}
            onChangeField={onChangeField}
          />
        </div>
      </section>

      <section className="pickup-sheet__instructions">
        <p>请填写您的联系方式，以便我司与您取得联系</p>
        <p>公司公章及合同章有效，个人客户须签字并按手印。</p>
        <p>如需变更提货信息，请先填写原信息，在备注一栏标明作废，在第二行中填写变更后的相关信息</p>
      </section>

      <footer className="pickup-sheet__footer">
        <div className="signature-canvas pickup-sheet__signature-canvas">
          <div className="pickup-sheet__signature-grid">
            <div className="pickup-sheet__signature-cell pickup-sheet__signature-cell--seal">
              <span className="pickup-sheet__signature-label">客户盖章</span>
            </div>
            <div className="pickup-sheet__signature-cell pickup-sheet__signature-cell--seal">
              <span className="pickup-sheet__signature-label">委托方盖章</span>
            </div>
            <div className="pickup-sheet__signature-cell">
              <span className="pickup-sheet__signature-label">负责人签字</span>
              {draft.signatureLayers.pickup.some((layer) => layer.kind === 'signature' && Boolean(layer.imageUrl.trim()))
                ? null
                : renderStaticValue(draft.operatorName.trim(), 'pickup-sheet__signature-value')}
            </div>
            <div className="pickup-sheet__signature-cell pickup-sheet__signature-cell--phone">
              <span className="pickup-sheet__signature-label">负责人联系电话</span>
              {renderStaticValue(draft.operatorPhone.trim(), 'pickup-sheet__signature-value')}
            </div>
          </div>
          <SignatureLayers
            layers={draft.signatureLayers.pickup}
            selectedLayer={selectedSignatureLayer}
            side="pickup"
            onChangeLayer={onChangeSignatureLayer}
            onSelectLayer={onSelectSignatureLayer}
          />
        </div>
      </footer>
    </article>
  )
}


function ExpandedSheetDialog({
  draft,
  deliveryDocument,
  expandedSide,
  open,
  fieldOptions,
  fieldValues,
  fillDateLabel = '填写日期',
  showDeliveryIssueDate = false,
  highlightMissing,
  missingFields,
  requiredMissingFields,
  selectedSignatureLayer,
  onChangeField,
  onChangeSignatureLayer,
  onClose,
  onSelectSignatureLayer,
  deliveryContext,
  readOnly,
}: {
  draft: ResolvedDocumentDraft
  deliveryDocument?: ResolvedDocumentDraft['deliveryDocument']
  expandedSide: DocumentSide
  open: boolean
  fieldOptions: Partial<Record<PreviewEditableField, PreviewFieldOption[]>>
  fieldValues: PreviewFieldValues
  fillDateLabel?: string
  showDeliveryIssueDate?: boolean
  highlightMissing: boolean
  missingFields: string[]
  requiredMissingFields: string[]
  selectedSignatureLayer?: SignatureLayerSelection | null
  onChangeField: (
    field: PreviewEditableField,
    value: string,
    slot?: string,
    interaction?: 'change' | 'commit',
  ) => void | Promise<void>
  onChangeSignatureLayer?: DocumentPreviewProps['onChangeSignatureLayer']
  onClose: () => void
  onSelectSignatureLayer?: (selection: SignatureLayerSelection) => void
  deliveryContext?: string
  readOnly: boolean
}) {
  const title = expandedSide === 'pickup'
    ? '提货单放大审阅'
    : `送货单放大审阅${deliveryContext ? `：${deliveryContext}` : ''}`
  const [localEditableField, setLocalEditableField] = useState<string | null>(null)
  const activateField = readOnly ? () => undefined : setLocalEditableField

  return (
    <DocumentPreviewDialog open={open} title={title} onClose={onClose}>
      {expandedSide === 'pickup' ? (
        <PickupSheet
          draft={draft.pickupDocument}
          editableField={readOnly ? null : localEditableField}
          fieldOptions={fieldOptions}
          fieldValues={fieldValues}
          fillDateLabel={fillDateLabel}
          highlightMissing={highlightMissing}
          missingFields={missingFields}
          requiredMissingFields={requiredMissingFields}
          selectedSignatureLayer={selectedSignatureLayer}
          onActivateField={activateField}
          onChangeField={onChangeField}
          onChangeSignatureLayer={onChangeSignatureLayer}
          onSelectSignatureLayer={onSelectSignatureLayer}
        />
      ) : (
        <DeliverySheet
          draft={deliveryDocument ?? draft.deliveryDocument}
          editableField={readOnly ? null : localEditableField}
          fallbackFillDate={draft.pickupDocument.fillDate}
          fieldOptions={fieldOptions}
          fieldValues={fieldValues}
          fillDateLabel={fillDateLabel}
          highlightMissing={highlightMissing}
          missingFields={missingFields}
          requiredMissingFields={requiredMissingFields}
          selectedSignatureLayer={selectedSignatureLayer}
          showIssueDate={showDeliveryIssueDate}
          sourceLineIndex={(deliveryDocument ?? draft.deliveryDocument).lineItems[0]?.sourceLineIndex}
          onActivateField={activateField}
          onChangeField={onChangeField}
          onChangeSignatureLayer={onChangeSignatureLayer}
          onSelectSignatureLayer={onSelectSignatureLayer}
        />
      )}
    </DocumentPreviewDialog>
  )
}

export const DocumentPreview = forwardRef<HTMLDivElement, DocumentPreviewProps>(
  function DocumentPreview(
    {
      draft,
      editableField,
      fieldOptions,
      fieldValues,
      highlightMissing = false,
      missingFields = [],
      requiredMissingFields = [],
      selectedSignatureLayer = null,
      zoom = 'fit',
      visibleSide,
      fitWithinViewport = false,
      readOnly = false,
      fillDateLabel = '填写日期',
      showDeliveryIssueDate = false,
      onActivateField,
      onChangeField,
      onChangeSignatureLayer,
      onSelectSignatureLayer,
    },
    ref,
  ) {
    const previewReturn = usePreviewReturn()
    const { ref: viewportRef, width: viewportWidth, height: viewportHeight } = useDocumentPreviewViewport(Boolean(draft))
    const [expandedSide, setExpandedSide] = useState<DocumentSide | null>(null)
    const [expandedDeliveryIndex, setExpandedDeliveryIndex] = useState(0)


    if (!draft) {
      return (
        <div className="document-preview-placeholder">
          <LoadingState message="正在根据当前选择解析正式单据..." />
        </div>
      )
    }

    const deliveryDocuments =
      draft.deliveryDocuments && draft.deliveryDocuments.length > 0
        ? draft.deliveryDocuments
        : [draft.deliveryDocument]
    const gap = 24
    const baseWidth = FORMAL_SHEET_WIDTH_PX
    const sheetCount = (visibleSide === 'delivery' ? 0 : 1) + (visibleSide === 'pickup' ? 0 : deliveryDocuments.length)
    const baseHeight = FORMAL_SHEET_HEIGHT_PX * sheetCount + gap * (sheetCount - 1)
    const fitScale = viewportWidth
      ? Math.min(1, Math.max(0.1, (viewportWidth - 24) / baseWidth),
          fitWithinViewport && viewportHeight ? Math.max(0.1, (viewportHeight - 24) / baseHeight) : 1)
      : 1
    const scale = zoom === 'fit' ? fitScale : Number(zoom) / 100

    return (
      <PreviewReadOnlyContext.Provider value={readOnly}>
        <div className="document-frame">
          <ScrollArea className="document-frame__viewport-scroll-area" viewportClassName="document-frame__viewport document-frame__viewport--dual" ref={viewportRef}>
            <div
              className="document-frame__stage"
              style={{
                width: `${baseWidth * scale}px`,
                height: `${baseHeight * scale}px`,
              }}
            >
              <div
                ref={ref}
                className="document-frame__scale document-frame__scale--dual"
                style={{
                  width: `${baseWidth}px`,
                  height: `${baseHeight}px`,
                  transform: `scale(${scale})`,
                }}
              >
                <div className="dual-sheet-stage">
                  {visibleSide !== 'delivery' ? <PickupSheet
                    draft={draft.pickupDocument}
                    editableField={editableField}
                    fieldOptions={fieldOptions}
                    fieldValues={fieldValues}
                    fillDateLabel={fillDateLabel}
                    highlightMissing={highlightMissing}
                    missingFields={missingFields}
                    requiredMissingFields={requiredMissingFields}
                    onActivateField={onActivateField}
                    onChangeField={onChangeField}
                    onChangeSignatureLayer={onChangeSignatureLayer}
                    onOpenExpanded={() => { previewReturn.prepare(); setExpandedSide('pickup') }}
                    onSelectSignatureLayer={onSelectSignatureLayer}
                    selectedSignatureLayer={selectedSignatureLayer}
                  /> : null}
                  {visibleSide !== 'pickup' ? deliveryDocuments.map((deliveryDocument, index) => (
                    <DeliverySheet
                      key={`delivery-${index}-${deliveryDocument.lineItems[0]?.sourceLineIndex ?? 'unindexed'}`}
                      draft={deliveryDocument}
                      expandContext={deliveryPreviewContext(deliveryDocument, index, deliveryDocuments.length)}
                      editableField={editableField}
                      fallbackFillDate={draft.pickupDocument.fillDate}
                      fieldOptions={fieldOptions}
                      fieldValues={fieldValues}
                      fillDateLabel={fillDateLabel}
                      highlightMissing={highlightMissing}
                      missingFields={missingFields}
                      requiredMissingFields={requiredMissingFields}
                      showIssueDate={showDeliveryIssueDate}
                      onActivateField={onActivateField}
                      onChangeField={onChangeField}
                      onChangeSignatureLayer={onChangeSignatureLayer}
                      onOpenExpanded={() => {
                        previewReturn.prepare()
                        setExpandedDeliveryIndex(index)
                        setExpandedSide('delivery')
                      }}
                      onSelectSignatureLayer={onSelectSignatureLayer}
                      selectedSignatureLayer={selectedSignatureLayer}
                      sourceLineIndex={deliveryDocument.lineItems[0]?.sourceLineIndex}
                    />
                  )) : null}
                </div>
              </div>
            </div>
          </ScrollArea>
        </div>

        <ExpandedSheetDialog
          draft={draft}
          deliveryDocument={deliveryDocuments[expandedDeliveryIndex] ?? deliveryDocuments[0]}
          deliveryContext={deliveryPreviewContext(
            deliveryDocuments[expandedDeliveryIndex] ?? deliveryDocuments[0],
            expandedDeliveryIndex,
            deliveryDocuments.length,
          )}
          expandedSide={expandedSide ?? 'pickup'}
          fillDateLabel={fillDateLabel}
          open={Boolean(expandedSide)}
          readOnly={readOnly}
          showDeliveryIssueDate={showDeliveryIssueDate}
          fieldOptions={fieldOptions}
          fieldValues={fieldValues}
          highlightMissing={highlightMissing}
          missingFields={missingFields}
          requiredMissingFields={requiredMissingFields}
          selectedSignatureLayer={selectedSignatureLayer}
          onChangeField={onChangeField}
          onChangeSignatureLayer={onChangeSignatureLayer}
          onClose={() => setExpandedSide(null)}
          onSelectSignatureLayer={onSelectSignatureLayer}
        />
      </PreviewReadOnlyContext.Provider>
    )
  },
)

import { renderStaticValue } from './documentPreviewShared'
import { IconButton } from '@trada/ui/controls'
import { Maximize2 } from 'lucide-react'
import { normalizeBatchText } from '@trada/formdesk-domain/intake'
import { DELIVERY_DOCUMENT_DETAIL_LINE_COUNT } from '@trada/formdesk-domain/documentLines'
import type { ResolvedDocumentDraft } from '@trada/formdesk-domain/types'
import { createEmptyResolvedLineItem, displayDate, isPreviewMissing, slash, type DocumentPreviewProps, type PreviewEditableField, type PreviewFieldOption, type PreviewFieldValues, type SignatureLayerSelection } from './documentPreviewModel'
import { EditablePreviewValue, SignatureLayers } from './DocumentPreviewElements'
export function DeliverySheet({
  draft,
  editableField,
  fallbackFillDate,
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
  showIssueDate = false,
  expandContext,
  sourceLineIndex,
}: {
  draft: ResolvedDocumentDraft['deliveryDocument']
  editableField: string | null
  fallbackFillDate?: string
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
  showIssueDate?: boolean
  expandContext?: string
  sourceLineIndex?: number
}) {
  const deliveryRows = Array.from(
    { length: DELIVERY_DOCUMENT_DETAIL_LINE_COUNT },
    (_, index) => draft.lineItems[index] ?? createEmptyResolvedLineItem(),
  )
  const missingFor = (field: PreviewEditableField, displayValue: string) =>
    isPreviewMissing(field, displayValue, highlightMissing, missingFields, requiredMissingFields)
  const deliverySlot = (suffix: string, fallback: string) =>
    sourceLineIndex === undefined ? fallback : `delivery-row-${sourceLineIndex + 1}-${suffix}`
  const deliveryEditorValue = (value: string) => value === '/' ? '' : value

  return (
    <article
      className="paper-sheet delivery-sheet"
      data-export-sheet="delivery"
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
          label={`放大送货单预览${expandContext ? `：${expandContext}` : ''}`}
          onClick={(event) => {
            event.stopPropagation()
            onActivateField(null)
            onOpenExpanded()
          }}
        />
      ) : null}
      <header className="delivery-sheet__header">
        <h2>{draft.serviceCompanyName.trim() ? <span>{draft.serviceCompanyName}</span> : null}</h2>
        <h3>送货单</h3>
      </header>

      <div className="paper-table-shell">
        <table className="paper-table delivery-sheet__meta delivery-sheet__meta--dispatch">
          <colgroup>
            <col className="delivery-sheet__col delivery-sheet__col--label" />
            <col className="delivery-sheet__col delivery-sheet__col--wide" />
            <col className="delivery-sheet__col delivery-sheet__col--label" />
            <col className="delivery-sheet__col delivery-sheet__col--compact" />
            <col className="delivery-sheet__col delivery-sheet__col--label" />
            <col className="delivery-sheet__col delivery-sheet__col--wide" />
          </colgroup>
          <tbody>
            <tr>
              <th>客户</th>
              <td>
                <EditablePreviewValue
                  displayValue={slash(draft.customerName)}
                  editableField={editableField}
                  field="customerId"
                  fieldOptions={fieldOptions}
                  fieldValues={fieldValues}
                  label="客户"
                  missing={missingFor('customerId', draft.customerName)}
                  slot={deliverySlot('customer', 'delivery-customer')}
                  onActivateField={onActivateField}
                  onChangeField={onChangeField}
                />
              </td>
              <th>下游销售合同编号</th>
              <td>
                <EditablePreviewValue
                  displayValue={slash(draft.downstreamContractNumber)}
                  editableField={editableField}
                  editor="text"
                  field="downstreamContractNumber"
                  fieldOptions={fieldOptions}
                  fieldValues={fieldValues}
                  label="下游销售合同编号"
                  slot={deliverySlot('downstream-contract-number', 'delivery-downstream-contract-number')}
                  onActivateField={onActivateField}
                  onChangeField={onChangeField}
                />
              </td>
              <th>发货日期</th>
              <td>
                <EditablePreviewValue
            displayValue={displayDate(draft.shippingDate)}
                  editableField={editableField}
                  editor="date"
                  field="shippingDate"
                  fieldOptions={fieldOptions}
                  fieldValues={fieldValues}
                  label="发货日期"
                  missing={missingFor('shippingDate', draft.shippingDate)}
                  slot={deliverySlot('shipping-date', 'delivery-shipping-date')}
                  onActivateField={onActivateField}
                  onChangeField={onChangeField}
                />
              </td>
            </tr>
            <tr>
              <th>到货日期</th>
              <td>
                <EditablePreviewValue
            displayValue={displayDate(draft.arrivalDate)}
                  editableField={editableField}
                  editor="date"
                  field="arrivalDate"
                  fieldOptions={fieldOptions}
                  fieldValues={fieldValues}
                  label="到货日期"
                  missing={missingFor('arrivalDate', draft.arrivalDate)}
                  slot={deliverySlot('arrival-date', 'delivery-arrival-date')}
                  onActivateField={onActivateField}
                  onChangeField={onChangeField}
                />
              </td>
              <th>收货人</th>
              <td>
                <EditablePreviewValue
                  displayValue={slash(draft.receiverName)}
                  editableField={editableField}
                  editor="text"
                  editorValue={deliveryEditorValue(draft.receiverName)}
                  field="receiverName"
                  fieldOptions={fieldOptions}
                  fieldValues={fieldValues}
                  label="收货人"
                  missing={missingFor('receiverName', draft.receiverName)}
                  slot={deliverySlot('receiver-name', 'delivery-receiver-name')}
                  onActivateField={onActivateField}
                  onChangeField={onChangeField}
                />
              </td>
              <th>收货电话</th>
              <td>
                <EditablePreviewValue
                  displayValue={slash(draft.receiverPhone)}
                  editableField={editableField}
                  editor="text"
                  editorValue={deliveryEditorValue(draft.receiverPhone)}
                  field="receiverPhone"
                  fieldOptions={fieldOptions}
                  fieldValues={fieldValues}
                  label="收货电话"
                  missing={missingFor('receiverPhone', draft.receiverPhone)}
                  slot={deliverySlot('receiver-phone', 'delivery-receiver-phone')}
                  onActivateField={onActivateField}
                  onChangeField={onChangeField}
                />
              </td>
            </tr>
            <tr>
              <th>客户收货时间</th>
              <td>
                <EditablePreviewValue
                  displayValue={slash(draft.customerReceivingTime)}
                  editableField={editableField}
                  editor="text"
                  editorValue={deliveryEditorValue(draft.customerReceivingTime)}
                  field="customerReceivingTime"
                  fieldOptions={fieldOptions}
                  fieldValues={fieldValues}
                  label="客户收货时间"
                  missing={missingFor('customerReceivingTime', draft.customerReceivingTime)}
                  slot={deliverySlot('customer-receiving-time', 'delivery-customer-receiving-time')}
                  onActivateField={onActivateField}
                  onChangeField={onChangeField}
                />
              </td>
              <th>车号</th>
              <td>
                <EditablePreviewValue
                  displayValue={slash(draft.vehicleNumber)}
                  editableField={editableField}
                  editor="text"
                  editorValue={deliveryEditorValue(draft.vehicleNumber)}
                  field="vehicleNumber"
                  fieldOptions={fieldOptions}
                  fieldValues={fieldValues}
                  label="车号"
                  missing={missingFor('vehicleNumber', draft.vehicleNumber)}
                  slot={deliverySlot('vehicle-number', 'delivery-vehicle-number')}
                  onActivateField={onActivateField}
                  onChangeField={onChangeField}
                />
              </td>
              <th>车型</th>
              <td>
                <EditablePreviewValue
                  displayValue={slash(draft.vehicleType)}
                  editableField={editableField}
                  editor="text"
                  editorValue={deliveryEditorValue(draft.vehicleType)}
                  field="vehicleType"
                  fieldOptions={fieldOptions}
                  fieldValues={fieldValues}
                  label="车型"
                  missing={missingFor('vehicleType', draft.vehicleType)}
                  slot={deliverySlot('vehicle-type', 'delivery-vehicle-type')}
                  onActivateField={onActivateField}
                  onChangeField={onChangeField}
                />
              </td>
            </tr>
            {showIssueDate ? (
              <tr>
                <th>司机</th>
                <td>
                  <EditablePreviewValue
                    displayValue={slash(draft.driverName)}
                    editableField={editableField}
                    editor="text"
                    editorValue={deliveryEditorValue(draft.driverName)}
                    field="driverName"
                    fieldOptions={fieldOptions}
                    fieldValues={fieldValues}
                    label="司机"
                    missing={missingFor('driverName', draft.driverName)}
                    slot={deliverySlot('driver', 'delivery-driver')}
                    onActivateField={onActivateField}
                    onChangeField={onChangeField}
                  />
                </td>
                <th>司机电话</th>
                <td>
                  <EditablePreviewValue
                    displayValue={slash(draft.driverPhone)}
                    editableField={editableField}
                    editor="text"
                    editorValue={deliveryEditorValue(draft.driverPhone)}
                    field="driverPhone"
                    fieldOptions={fieldOptions}
                    fieldValues={fieldValues}
                    label="司机电话"
                    missing={missingFor('driverPhone', draft.driverPhone)}
                    slot={deliverySlot('driver-phone', 'delivery-driver-phone')}
                    onActivateField={onActivateField}
                    onChangeField={onChangeField}
                  />
                </td>
                <th>{fillDateLabel}</th>
                <td>
                  <EditablePreviewValue
                    displayValue={displayDate(draft.fillDate ?? fallbackFillDate ?? '')}
                    editableField={editableField}
                    editor="date"
                    field="fillDate"
                    fieldOptions={fieldOptions}
                    fieldValues={fieldValues}
                    label={fillDateLabel}
                    missing={missingFor('fillDate', draft.fillDate ?? fallbackFillDate ?? '')}
                    slot={deliverySlot('fill-date', 'delivery-fill-date')}
                    onActivateField={onActivateField}
                    onChangeField={onChangeField}
                  />
                </td>
              </tr>
            ) : (
              <tr>
                <th>司机</th>
                <td colSpan={2}>
                  <EditablePreviewValue
                    displayValue={slash(draft.driverName)}
                    editableField={editableField}
                    editor="text"
                    editorValue={deliveryEditorValue(draft.driverName)}
                    field="driverName"
                    fieldOptions={fieldOptions}
                    fieldValues={fieldValues}
                    label="司机"
                    missing={missingFor('driverName', draft.driverName)}
                    slot={deliverySlot('driver', 'delivery-driver')}
                    onActivateField={onActivateField}
                    onChangeField={onChangeField}
                  />
                </td>
                <th>司机电话</th>
                <td colSpan={2}>
                  <EditablePreviewValue
                    displayValue={slash(draft.driverPhone)}
                    editableField={editableField}
                    editor="text"
                    editorValue={deliveryEditorValue(draft.driverPhone)}
                    field="driverPhone"
                    fieldOptions={fieldOptions}
                    fieldValues={fieldValues}
                    label="司机电话"
                    missing={missingFor('driverPhone', draft.driverPhone)}
                    slot={deliverySlot('driver-phone', 'delivery-driver-phone')}
                    onActivateField={onActivateField}
                    onChangeField={onChangeField}
                  />
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <div className="paper-table-shell">
        <table className="paper-table delivery-sheet__meta delivery-sheet__meta--receiver">
          <colgroup>
            <col className="delivery-sheet__col delivery-sheet__col--receiver-title" />
            <col className="delivery-sheet__col delivery-sheet__col--label" />
            <col className="delivery-sheet__col delivery-sheet__col--mid" />
            <col className="delivery-sheet__col delivery-sheet__col--label" />
            <col className="delivery-sheet__col delivery-sheet__col--wide" />
          </colgroup>
          <tbody>
            <tr>
              <th rowSpan={3}>发运信息</th>
              <th>发货仓</th>
              <td>
                <EditablePreviewValue
                  displayValue={slash(draft.originName)}
                  editableField={editableField}
                  editor="text"
                  field="originName"
                  fieldOptions={fieldOptions}
                  fieldValues={fieldValues}
                  label="发货仓"
                  missing={missingFor('originName', draft.originName)}
                  slot={deliverySlot('origin', 'delivery-origin')}
                  onActivateField={onActivateField}
                  onChangeField={onChangeField}
                />
              </td>
              <th>送达仓</th>
              <td>
                <EditablePreviewValue
                  displayValue={slash(draft.receiverWarehouseName)}
                  editableField={editableField}
                  editor="text"
                  editorValue={deliveryEditorValue(draft.receiverWarehouseName)}
                  field="receiverWarehouseName"
                  fieldOptions={fieldOptions}
                  fieldValues={fieldValues}
                  label="送达仓"
                  missing={missingFor('receiverWarehouseName', draft.receiverWarehouseName)}
                  slot={deliverySlot('receiver-warehouse', 'delivery-receiver-warehouse')}
                  onActivateField={onActivateField}
                  onChangeField={onChangeField}
                />
              </td>
            </tr>
            <tr>
              <th>目的地城市</th>
              <td colSpan={3}>
                <EditablePreviewValue
                  displayValue={slash(draft.destinationName)}
                  editableField={editableField}
                  editor="text"
                  editorValue={deliveryEditorValue(draft.destinationName)}
                  field="destinationName"
                  fieldOptions={fieldOptions}
                  fieldValues={fieldValues}
                  label="目的地城市"
                  missing={missingFor('destinationName', draft.destinationName)}
                  slot={deliverySlot('destination', 'delivery-destination')}
                  onActivateField={onActivateField}
                  onChangeField={onChangeField}
                />
              </td>
            </tr>
            <tr>
              <th>收货地址</th>
              <td className="paper-cell--wrap" colSpan={3}>
                <EditablePreviewValue
                  displayValue={slash(draft.receiverAddress)}
                  editableField={editableField}
                  editor="text"
                  editorValue={deliveryEditorValue(draft.receiverAddress)}
                  field="receiverAddress"
                  fieldOptions={fieldOptions}
                  fieldValues={fieldValues}
                  label="收货地址"
                  missing={missingFor('receiverAddress', draft.receiverAddress)}
                  slot={deliverySlot('receiver-address', 'delivery-receiver-address')}
                  onActivateField={onActivateField}
                  onChangeField={onChangeField}
                />
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <section className="delivery-sheet__detail-wrap">
        <div className="paper-table-shell delivery-sheet__detail-shell">
          <table className="paper-table delivery-sheet__detail">
            <colgroup>
              <col className="delivery-sheet__col delivery-sheet__col--seq" />
              <col className="delivery-sheet__col delivery-sheet__col--product" />
              <col className="delivery-sheet__col delivery-sheet__col--spec" />
              <col className="delivery-sheet__col delivery-sheet__col--unit" />
              <col className="delivery-sheet__col delivery-sheet__col--tonnage" />
              <col className="delivery-sheet__col delivery-sheet__col--quantity" />
              <col className="delivery-sheet__col delivery-sheet__col--batch" />
              <col className="delivery-sheet__col delivery-sheet__col--notes" />
            </colgroup>
            <thead>
              <tr>
                <th>序号</th>
                <th>品名</th>
                <th>规格</th>
                <th>单位</th>
                <th>送货吨数</th>
                <th>送货件数</th>
                <th>批次</th>
                <th>备注</th>
              </tr>
            </thead>
            <tbody>
              {deliveryRows.map((lineItem, index) => {
                const rowLabel = `送货单第${index + 1}行`
                const isSplitPaddedEmptyRow = sourceLineIndex !== undefined && lineItem.sourceLineIndex === undefined
                const slotRowNumber = (lineItem.sourceLineIndex ?? index) + 1
                const hasBatchContent = index === 0 || Boolean(lineItem.productId)

                return (
                  <tr key={rowLabel}>
                    <td>{index + 1}</td>
                    <td>
                      {isSplitPaddedEmptyRow ? renderStaticValue('') : (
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
                        slot={`delivery-row-${slotRowNumber}-product`}
                        onActivateField={onActivateField}
                        onChangeField={onChangeField}
                      />
                      )}
                    </td>
                    <td>{renderStaticValue(lineItem.productSpecification === '/' ? '' : lineItem.productSpecification)}</td>
                    <td>{renderStaticValue(lineItem.productUnit === '/' ? '' : lineItem.productUnit)}</td>
                    <td>
                      {isSplitPaddedEmptyRow ? renderStaticValue('') : (
                      <EditablePreviewValue
                        displayValue={lineItem.deliveryTonnage === '/' ? '' : lineItem.deliveryTonnage}
                        editorValue={lineItem.deliveryTonnage === '/' ? '' : lineItem.deliveryTonnage}
                        editableField={editableField}
                        emptyHint="点击填写"
                        editor="text"
                        field="deliveryTonnage"
                        fieldOptions={fieldOptions}
                        fieldValues={fieldValues}
                        label={`${rowLabel}送货吨数`}
                        slot={`delivery-row-${slotRowNumber}-delivery-tonnage`}
                        onActivateField={onActivateField}
                        onChangeField={onChangeField}
                      />
                      )}
                    </td>
                    <td>
                      {isSplitPaddedEmptyRow ? renderStaticValue('') : (
                      <EditablePreviewValue
                        displayValue={lineItem.deliveryQuantity}
                        editorValue={lineItem.deliveryQuantity === '/' ? '' : lineItem.deliveryQuantity}
                        editableField={editableField}
                        emptyHint="点击填写"
                        editor="text"
                        field="deliveryQuantity"
                        fieldOptions={fieldOptions}
                        fieldValues={fieldValues}
                        label={`${rowLabel}送货件数`}
                        slot={`delivery-row-${slotRowNumber}-delivery-quantity`}
                        onActivateField={onActivateField}
                        onChangeField={onChangeField}
                      />
                      )}
                    </td>
                    <td className="paper-cell--batch">
                      {isSplitPaddedEmptyRow ? renderStaticValue('') : (
                      <EditablePreviewValue
                        displayValue={hasBatchContent && lineItem.batch !== '/' ? normalizeBatchText(lineItem.batch) : ''}
                        editorValue={lineItem.batch === '/' ? '' : lineItem.batch}
                        editableField={editableField}
                        emptyHint="点击填写"
                        editor="multiline"
                        field="batch"
                        fieldOptions={fieldOptions}
                        fieldValues={fieldValues}
                        label={`${rowLabel}批次`}
                        slot={`delivery-row-${slotRowNumber}-batch`}
                        onActivateField={onActivateField}
                        onChangeField={onChangeField}
                      />
                      )}
                    </td>
                    <td className="paper-cell--wrap">
                      {isSplitPaddedEmptyRow ? renderStaticValue('') : (
                      <EditablePreviewValue
                        displayValue={lineItem.deliveryNotes === '/' ? '' : lineItem.deliveryNotes}
                        editorValue={lineItem.deliveryNotes === '/' ? '' : lineItem.deliveryNotes}
                        editableField={editableField}
                        emptyHint="点击填写"
                        editor="text"
                        field="deliveryNotes"
                        fieldOptions={fieldOptions}
                        fieldValues={fieldValues}
                        label={`${rowLabel}备注`}
                        slot={`delivery-row-${slotRowNumber}-delivery-notes`}
                        onActivateField={onActivateField}
                        onChangeField={onChangeField}
                      />
                      )}
                    </td>
                  </tr>
                )
              })}
              <tr className="delivery-sheet__total-row">
                <td colSpan={5}>合计</td>
                <td>{renderStaticValue(draft.totalShipmentQuantity)}</td>
                <td colSpan={2} />
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <footer className="delivery-sheet__footer">
        <div className="signature-canvas delivery-sheet__signature-canvas">
          <div className="delivery-sheet__signature-grid">
            <div className="delivery-sheet__signature-slot delivery-sheet__signature-slot--seal">
              <span>客户盖章</span>
            </div>
            <div className="delivery-sheet__signature-slot delivery-sheet__signature-slot--seal">
              <span>发货方盖章</span>
            </div>
            <div className="delivery-sheet__signature-slot">
              <span>收货人（签字）</span>
            </div>
            <div className="delivery-sheet__signature-slot">
              <span>配送人（签字）</span>
            </div>
          </div>
          <SignatureLayers
            layers={draft.signatureLayers.delivery}
            selectedLayer={selectedSignatureLayer}
            side="delivery"
            onChangeLayer={onChangeSignatureLayer}
            onSelectLayer={onSelectSignatureLayer}
          />
        </div>
      </footer>
    </article>
  )
}


import { forwardRef, useEffect, useId, useRef, useState } from 'react'
import { Maximize2 } from 'lucide-react'
import { ChoiceSelectControl } from '@trada/ui/choiceSelect'
import { Button, IconButton } from '@trada/ui/controls'
import { DateInput } from '@trada/ui/form'
import { useDialogFocusLifecycle } from '@trada/ui/surfaces'
import { normalizeBatchText } from '@trada/formdesk-domain/intake'

import {
  DELIVERY_DOCUMENT_DETAIL_LINE_COUNT,
  DOCUMENT_DETAIL_LINE_COUNT,
} from '../../shared/documentLines'
import type { ResolvedDocumentDraft, ResolvedDocumentLineItem, SignatureLayer } from '../../shared/types'

const FORMAL_SHEET_WIDTH_PX = 1080
const FORMAL_SHEET_HEIGHT_PX = (FORMAL_SHEET_WIDTH_PX * 210) / 297

export type PreviewZoom = 'fit' | '50' | '75' | '100' | '125'
export const PREVIEW_CREATE_OPTION = '__create__'
type DocumentSide = 'pickup' | 'delivery'
type SignatureLayerSelection = { side: DocumentSide; id: string }
type ResizeCorner = 'nw' | 'ne' | 'sw' | 'se'
type MissingHighlight = false | 'required' | 'optional'

export type PreviewEditableField =
  | 'serviceCompanyId'
  | 'customerId'
  | 'productId'
  | 'upstreamCompanyName'
  | 'pickupWarehouseName'
  | 'originName'
  | 'destinationName'
  | 'receiverWarehouseName'
  | 'receiverName'
  | 'receiverPhone'
  | 'receiverAddress'
  | 'pickupDate'
  | 'shippingDate'
  | 'arrivalDate'
  | 'fillDate'
  | 'pickupTonnage'
  | 'deliveryTonnage'
  | 'pickupQuantity'
  | 'deliveryQuantity'
  | 'shipmentQuantity'
  | 'batch'
  | 'upstreamContractNumber'
  | 'downstreamContractNumber'
  | 'customerReceivingTime'
  | 'vehicleNumber'
  | 'vehicleType'
  | 'driverName'
  | 'driverPhone'
  | 'driverIdCard'
  | 'pickupNotes'
  | 'deliveryNotes'

export interface PreviewFieldOption {
  label: string
  value: string
}

export type PreviewFieldValues = Record<PreviewEditableField, string>

interface DocumentPreviewProps {
  draft: ResolvedDocumentDraft | null
  editableField: string | null
  fieldOptions: Partial<Record<PreviewEditableField, PreviewFieldOption[]>>
  fieldValues: PreviewFieldValues
  highlightMissing?: boolean
  missingFields?: string[]
  requiredMissingFields?: string[]
  selectedSignatureLayer?: SignatureLayerSelection | null
  zoom?: PreviewZoom
  onActivateField: (field: string | null) => void
  onChangeField: (
    field: PreviewEditableField,
    value: string,
    slot?: string,
    interaction?: 'change' | 'commit',
  ) => void | Promise<void>
  onChangeSignatureLayer?: (
    side: DocumentSide,
    id: string,
    patch: Partial<Pick<SignatureLayer, 'x' | 'y' | 'width' | 'height' | 'rotation'>>,
  ) => void
  onSelectSignatureLayer?: (selection: SignatureLayerSelection) => void
}

interface EditableValueProps {
  displayValue: string
  editableField: string | null
  editorValue?: string
  emptyHint?: string
  editor?: 'date' | 'multiline' | 'select' | 'text'
  field: PreviewEditableField
  fieldOptions: Partial<Record<PreviewEditableField, PreviewFieldOption[]>>
  fieldValues: PreviewFieldValues
  label: string
  missing?: boolean | MissingHighlight
  slot?: string
  onActivateField: (field: string | null) => void
  onChangeField: (
    field: PreviewEditableField,
    value: string,
    slot?: string,
    interaction?: 'change' | 'commit',
  ) => void | Promise<void>
}

function slash(value: string): string {
  return value.trim() || '/'
}

function displayDate(value: string): string {
  return slash(value).replace(/^(\d{4})-(\d{2})-(\d{2})$/, '$1/$2/$3')
}

function renderStaticValue(value: string, className = 'paper-value-text') {
  const normalizedValue = value.trim()
  const displayValue = normalizedValue || '\u00a0'

  return (
    <span
      className={`${className}${
        normalizedValue === '/' || !normalizedValue ? ` ${className}--empty` : ''
      }`}
    >
      {displayValue}
    </span>
  )
}

function isPreviewDateValue(value: string) {
  const normalized = value.trim()
  if (!normalized) return true
  const match = normalized.match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (!match) return false
  const year = Number(match[1])
  const month = Number(match[2]) - 1
  const day = Number(match[3])
  const date = new Date(year, month, day)
  return date.getFullYear() === year && date.getMonth() === month && date.getDate() === day
}

function InlineDateEditor({
  field,
  label,
  slot,
  value,
  onActivateField,
  onChangeField,
}: Pick<EditableValueProps, 'field' | 'label' | 'slot' | 'onActivateField' | 'onChangeField'> & { value: string }) {
  const [draftValue, setDraftValue] = useState(value)

  useEffect(() => {
    setDraftValue(value)
  }, [value])

  function updateDraft(value: string) {
    setDraftValue(value)
    if (isPreviewDateValue(value)) {
      void onChangeField(field, value, slot)
    }
  }

  function commitDraft(value: string) {
    if (isPreviewDateValue(value)) {
      void onChangeField(field, value, slot, 'commit')
    }
    onActivateField(null)
  }

  return (
    <span onClick={(event) => event.stopPropagation()}>
      <DateInput
        ariaLabel={`快速填写-${label}`}
        autoFocus
        className="paper-field-input"
        value={draftValue}
        onChange={updateDraft}
        onCommit={commitDraft}
      />
    </span>
  )
}

function EditablePreviewValue({
  displayValue,
  editableField,
  editorValue,
  emptyHint,
  editor = 'select',
  field,
  fieldOptions,
  fieldValues,
  label,
  missing = false,
  slot,
  onActivateField,
  onChangeField,
}: EditableValueProps) {
  const options = fieldOptions[field] ?? []
  const activationKey = `${field}:${slot ?? 'default'}`
  const normalizedDisplayValue = displayValue.trim()
  const resolvedEditorValue = editorValue ?? fieldValues[field]
  const isEditing =
    editableField === activationKey && (editor === 'select' ? options.length > 0 : true)

  if (isEditing) {
    if (editor === 'date') {
      return (
        <InlineDateEditor
          field={field}
          label={label}
          slot={slot}
          value={resolvedEditorValue}
          onActivateField={onActivateField}
          onChangeField={onChangeField}
        />
      )
    }

    if (editor === 'text') {
      return (
        <input
          aria-label={`快速填写-${label}`}
          autoFocus
          className="paper-field-input"
          type="text"
          defaultValue={resolvedEditorValue}
          onBlur={(event) => {
            void onChangeField(field, event.currentTarget.value, slot, 'commit')
            onActivateField(null)
          }}
          onChange={(event) => {
            void onChangeField(field, event.target.value, slot)
          }}
          onClick={(event) => event.stopPropagation()}
        />
      )
    }

    if (editor === 'multiline') {
      return (
        <textarea
          aria-label={`快速填写-${label}`}
          autoFocus
          className="paper-field-input paper-field-input--multiline"
          defaultValue={resolvedEditorValue}
          rows={2}
          onBlur={(event) => {
            void onChangeField(field, normalizeBatchText(event.currentTarget.value), slot, 'commit')
            onActivateField(null)
          }}
          onChange={(event) => {
            void onChangeField(field, event.target.value, slot)
          }}
          onClick={(event) => event.stopPropagation()}
        />
      )
    }

    return (
      <div onClick={(event) => event.stopPropagation()}>
        <ChoiceSelectControl
          ariaLabel={`快速选择-${label}`}
          autoFocus
          label={label}
          selectedValues={resolvedEditorValue ? [resolvedEditorValue] : []}
          onSelectedValuesChange={(values) => {
            void onChangeField(field, values[0] ?? '', slot)
            onActivateField(null)
          }}
          options={options.filter((option) => option.value)}
          allLabel={options.find((option) => !option.value)?.label ?? '请选择'}
          rootClassName="choice-select paper-field-select-control"
          sortOptions={false}
          triggerClassName="choice-select-trigger paper-field-select"
          onBlur={() => onActivateField(null)}
          onOpenChange={(open) => {
            if (!open) onActivateField(null)
          }}
        />
      </div>
    )
  }

  const isRequiredMissing = missing === true || missing === 'required'
  const isOptionalMissing = missing === 'optional'
  const buttonClassName = [
    'paper-field-button',
    isRequiredMissing ? 'paper-field-button--missing' : '',
    isOptionalMissing ? 'paper-field-button--optional' : '',
    normalizedDisplayValue
      ? normalizedDisplayValue === '/'
        ? 'paper-field-button--empty'
        : ''
      : emptyHint
        ? 'paper-field-button--hint'
        : 'paper-field-button--empty',
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <button
      aria-label={`${label}：${normalizedDisplayValue || emptyHint || '空白'}`}
      className={buttonClassName}
      data-empty-hint={!normalizedDisplayValue ? emptyHint ?? '' : ''}
      data-preview-editable={field}
      type="button"
      onClick={(event) => {
        event.stopPropagation()
        onActivateField(activationKey)
      }}
    >
      {normalizedDisplayValue || '\u00a0'}
    </button>
  )
}

function missingLabelForPreviewField(field: PreviewEditableField): string | null {
  const labels: Partial<Record<PreviewEditableField, string>> = {
    serviceCompanyId: '我方抬头',
    customerId: '客户',
    productId: '产品',
    upstreamCompanyName: '上游公司',
    pickupWarehouseName: '提货仓',
    originName: '提货仓',
    destinationName: '收货仓',
    receiverWarehouseName: '收货仓',
    receiverName: '收货人',
    receiverPhone: '收货电话',
    receiverAddress: '收货地址',
    pickupDate: '提货日期',
    shippingDate: '提货日期',
    arrivalDate: '到货日期',
    fillDate: '填表日期',
    upstreamContractNumber: '合同编号',
    customerReceivingTime: '客户收货时间',
    vehicleNumber: '车牌号',
    vehicleType: '车型',
    driverName: '司机',
    driverPhone: '司机电话',
    driverIdCard: '司机身份证',
    batch: '批次',
  }

  return labels[field] ?? null
}

function isPreviewMissing(
  field: PreviewEditableField,
  displayValue: string,
  highlightMissing: boolean,
  missingFields: string[],
  requiredMissingFields: string[],
): MissingHighlight {
  const label = missingLabelForPreviewField(field)
  const normalizedDisplayValue = displayValue.trim()

  if (
    !highlightMissing ||
    !label ||
    !missingFields.includes(label) ||
    (normalizedDisplayValue && normalizedDisplayValue !== '/')
  ) {
    return false
  }

  return requiredMissingFields.includes(label) ? 'required' : 'optional'
}

function createEmptyResolvedLineItem(): ResolvedDocumentLineItem {
  return {
    productId: '',
    productName: '/',
    productSpecification: '/',
    productUnit: '/',
    vehicleNumber: '/',
    vehicleType: '/',
    driverName: '/',
    driverPhone: '/',
    driverIdCard: '/',
    pickupTonnage: '',
    deliveryTonnage: '',
    pickupQuantity: '',
    deliveryQuantity: '',
    shipmentQuantity: '',
    batch: '',
    pickupNotes: '',
    deliveryNotes: '',
  }
}

function getCanvasPoint(canvas: HTMLElement, event: Pick<PointerEvent, 'clientX' | 'clientY'>) {
  const rect = canvas.getBoundingClientRect()
  const scaleX = rect.width ? canvas.offsetWidth / rect.width : 1
  const scaleY = rect.height ? canvas.offsetHeight / rect.height : 1

  return {
    x: (event.clientX - rect.left) * scaleX,
    y: (event.clientY - rect.top) * scaleY,
  }
}

function documentSideLabel(side: DocumentSide): string {
  return side === 'pickup' ? '提货单' : '送货单'
}

function deliveryPreviewContext(
  draft: ResolvedDocumentDraft['deliveryDocument'],
  index: number,
  total: number,
) {
  if (total <= 1) return ''

  const destination = [draft.receiverWarehouseName, draft.destinationName]
    .map((value) => value.trim())
    .find((value) => value && value !== '/')

  return destination ? `第${index + 1}份 · ${destination}` : `第${index + 1}份`
}

function cornerLabel(corner: ResizeCorner): string {
  const labels: Record<ResizeCorner, string> = {
    nw: '左上角',
    ne: '右上角',
    sw: '左下角',
    se: '右下角',
  }

  return labels[corner]
}

function layerStackRank(layer: SignatureLayer): number {
  return layer.kind === 'stamp' ? 1 : 0
}

function sortLayersForRendering(layers: SignatureLayer[]): SignatureLayer[] {
  return layers
    .map((layer, index) => ({ layer, index }))
    .sort((left, right) => layerStackRank(left.layer) - layerStackRank(right.layer) || left.index - right.index)
    .map((entry) => entry.layer)
}

function SignatureLayers({
  layers,
  selectedLayer,
  side,
  onChangeLayer,
  onSelectLayer,
}: {
  layers: SignatureLayer[]
  selectedLayer?: SignatureLayerSelection | null
  side: DocumentSide
  onChangeLayer?: DocumentPreviewProps['onChangeSignatureLayer']
  onSelectLayer?: (selection: SignatureLayerSelection) => void
}) {
  function startLayerDrag(layer: SignatureLayer, event: React.PointerEvent<HTMLButtonElement>) {
    const canvas = event.currentTarget.closest('.signature-canvas') as HTMLElement | null

    event.preventDefault()
    event.stopPropagation()
    onSelectLayer?.({ side, id: layer.id })

    if (!canvas || !onChangeLayer) {
      return
    }

    const origin = getCanvasPoint(canvas, event.nativeEvent)
    const startX = layer.x
    const startY = layer.y
    const handleMove = (moveEvent: PointerEvent) => {
      const nextPoint = getCanvasPoint(canvas, moveEvent)
      onChangeLayer(side, layer.id, {
        x: Math.round(startX + nextPoint.x - origin.x),
        y: Math.round(startY + nextPoint.y - origin.y),
      })
    }
    const handleEnd = () => {
      window.removeEventListener('pointermove', handleMove)
      window.removeEventListener('pointerup', handleEnd)
    }

    window.addEventListener('pointermove', handleMove)
    window.addEventListener('pointerup', handleEnd)
  }

  function startLayerRotation(layer: SignatureLayer, event: React.PointerEvent<HTMLButtonElement>) {
    const canvas = event.currentTarget.closest('.signature-canvas') as HTMLElement | null

    event.preventDefault()
    event.stopPropagation()
    onSelectLayer?.({ side, id: layer.id })

    if (!canvas || !onChangeLayer) {
      return
    }

    const center = {
      x: layer.x + layer.width / 2,
      y: layer.y + layer.height / 2,
    }
    const updateRotation = (moveEvent: PointerEvent) => {
      const point = getCanvasPoint(canvas, moveEvent)
      const nextRotation = Math.round((Math.atan2(point.y - center.y, point.x - center.x) * 180) / Math.PI + 90)

      onChangeLayer(side, layer.id, { rotation: nextRotation })
    }
    const handleEnd = () => {
      window.removeEventListener('pointermove', updateRotation)
      window.removeEventListener('pointerup', handleEnd)
    }

    window.addEventListener('pointermove', updateRotation)
    window.addEventListener('pointerup', handleEnd)
  }

  function startLayerResize(
    layer: SignatureLayer,
    corner: ResizeCorner,
    event: React.PointerEvent<HTMLButtonElement>,
  ) {
    const canvas = event.currentTarget.closest('.signature-canvas') as HTMLElement | null

    event.preventDefault()
    event.stopPropagation()
    onSelectLayer?.({ side, id: layer.id })

    if (!canvas || !onChangeLayer) {
      return
    }

    const minSize = 32
    const origin = getCanvasPoint(canvas, event.nativeEvent)
    const start = {
      x: layer.x,
      y: layer.y,
      width: layer.width,
      height: layer.height,
    }
    const handleMove = (moveEvent: PointerEvent) => {
      const point = getCanvasPoint(canvas, moveEvent)
      const deltaX = Math.round(point.x - origin.x)
      const deltaY = Math.round(point.y - origin.y)
      let nextX = start.x
      let nextY = start.y
      let nextWidth = start.width
      let nextHeight = start.height

      if (corner.includes('e')) {
        nextWidth = start.width + deltaX
      }
      if (corner.includes('w')) {
        nextWidth = start.width - deltaX
        nextX = start.x + deltaX
      }
      if (corner.includes('s')) {
        nextHeight = start.height + deltaY
      }
      if (corner.includes('n')) {
        nextHeight = start.height - deltaY
        nextY = start.y + deltaY
      }

      if (nextWidth < minSize) {
        if (corner.includes('w')) {
          nextX = start.x + start.width - minSize
        }
        nextWidth = minSize
      }
      if (nextHeight < minSize) {
        if (corner.includes('n')) {
          nextY = start.y + start.height - minSize
        }
        nextHeight = minSize
      }

      onChangeLayer(side, layer.id, {
        x: nextX,
        y: nextY,
        width: nextWidth,
        height: nextHeight,
      })
    }
    const handleEnd = () => {
      window.removeEventListener('pointermove', handleMove)
      window.removeEventListener('pointerup', handleEnd)
    }

    window.addEventListener('pointermove', handleMove)
    window.addEventListener('pointerup', handleEnd)
  }

  return (
    <>
      {sortLayersForRendering(layers).map((layer) => {
        const isSelected = selectedLayer?.side === side && selectedLayer.id === layer.id

        return (
          <div
            className={isSelected ? 'signature-layer signature-layer--selected' : 'signature-layer'}
            key={layer.id}
            style={{
              left: `${layer.x}px`,
              top: `${layer.y}px`,
              width: `${layer.width}px`,
              height: `${layer.height}px`,
              zIndex: layer.kind === 'stamp' ? 30 : 20,
              transform: `rotate(${layer.rotation}deg)`,
            }}
          >
            <button
              aria-label={`调整${documentSideLabel(side)}签章图层 ${layer.name}`}
              className="signature-layer__surface"
              type="button"
              onClick={(event) => {
                event.stopPropagation()
                onSelectLayer?.({ side, id: layer.id })
              }}
              onPointerDown={(event) => startLayerDrag(layer, event)}
            >
              <img alt={layer.name} draggable={false} src={layer.imageUrl} />
            </button>
            {isSelected ? (
              <>
                {(['nw', 'ne', 'sw', 'se'] as ResizeCorner[]).map((corner) => (
                  <button
                    aria-label={`缩放${documentSideLabel(side)}签章图层 ${layer.name} ${cornerLabel(corner)}`}
                    className={`signature-layer__resize-handle signature-layer__resize-handle--${corner}`}
                    key={corner}
                    type="button"
                    onClick={(event) => event.stopPropagation()}
                    onPointerDown={(event) => startLayerResize(layer, corner, event)}
                  />
                ))}
                <button
                  aria-label={`旋转${documentSideLabel(side)}签章图层 ${layer.name}`}
                  className="signature-layer__rotate-handle"
                  type="button"
                  onClick={(event) => event.stopPropagation()}
                  onPointerDown={(event) => startLayerRotation(layer, event)}
                />
              </>
            ) : null}
          </div>
        )
      })}
    </>
  )
}

function PickupSheet({
  draft,
  editableField,
  fieldOptions,
  fieldValues,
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
          <span>填写日期：</span>
          <EditablePreviewValue
            displayValue={displayDate(draft.fillDate)}
            editableField={editableField}
            editor="date"
            field="fillDate"
            fieldOptions={fieldOptions}
            fieldValues={fieldValues}
            label="填写日期"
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
              {renderStaticValue(draft.operatorName.trim(), 'pickup-sheet__signature-value')}
            </div>
            <div className="pickup-sheet__signature-cell pickup-sheet__signature-cell--phone">
              <span className="pickup-sheet__signature-label">联系电话</span>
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

function DeliverySheet({
  draft,
  editableField,
  fieldOptions,
  fieldValues,
  highlightMissing,
  missingFields,
  requiredMissingFields,
  onActivateField,
  onChangeField,
  onChangeSignatureLayer,
  onOpenExpanded,
  onSelectSignatureLayer,
  selectedSignatureLayer,
  expandContext,
  sourceLineIndex,
}: {
  draft: ResolvedDocumentDraft['deliveryDocument']
  editableField: string | null
  fieldOptions: Partial<Record<PreviewEditableField, PreviewFieldOption[]>>
  fieldValues: PreviewFieldValues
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
                const slotRowNumber = (lineItem.sourceLineIndex ?? index) + 1
                const hasBatchContent = index === 0 || Boolean(lineItem.productId)

                return (
                  <tr key={rowLabel}>
                    <td>{index + 1}</td>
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
                        slot={`delivery-row-${slotRowNumber}-product`}
                        onActivateField={onActivateField}
                        onChangeField={onChangeField}
                      />
                    </td>
                    <td>{renderStaticValue(lineItem.productSpecification === '/' ? '' : lineItem.productSpecification)}</td>
                    <td>{renderStaticValue(lineItem.productUnit === '/' ? '' : lineItem.productUnit)}</td>
                    <td>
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
                    </td>
                    <td>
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
                    </td>
                    <td className="paper-cell--batch">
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
                    </td>
                    <td className="paper-cell--wrap">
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

function ExpandedSheetDialog({
  draft,
  deliveryDocument,
  expandedSide,
  fieldOptions,
  fieldValues,
  highlightMissing,
  missingFields,
  requiredMissingFields,
  selectedSignatureLayer,
  onChangeField,
  onChangeSignatureLayer,
  onClose,
  onSelectSignatureLayer,
  deliveryContext,
}: {
  draft: ResolvedDocumentDraft
  deliveryDocument?: ResolvedDocumentDraft['deliveryDocument']
  expandedSide: DocumentSide
  fieldOptions: Partial<Record<PreviewEditableField, PreviewFieldOption[]>>
  fieldValues: PreviewFieldValues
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
}) {
  const title = expandedSide === 'pickup'
    ? '提货单放大审阅'
    : `送货单放大审阅${deliveryContext ? `：${deliveryContext}` : ''}`
  const titleId = useId()
  const [localEditableField, setLocalEditableField] = useState<string | null>(null)
  const { containerRef, handleDialogKeyDown } = useDialogFocusLifecycle<HTMLDivElement>({
    open: true,
    onClose,
  })

  return (
    <div
      aria-labelledby={titleId}
      aria-modal="true"
      className="document-preview-modal trada-motion-backdrop"
      ref={containerRef}
      role="dialog"
      tabIndex={-1}
      onClick={onClose}
      onKeyDown={handleDialogKeyDown}
    >
      <div className="document-preview-modal__dialog trada-motion-surface trada-motion-surface--dialog">
        <div
          className="document-preview-modal__header"
          onClick={(event) => event.stopPropagation()}
        >
          <strong id={titleId}>{title}</strong>
          <Button aria-label="关闭放大预览" onClick={onClose}>
            关闭
          </Button>
        </div>
        <div className="document-preview-modal__body" onClick={onClose}>
          <div
            className="document-preview-modal__sheet-shell"
            onClick={(event) => event.stopPropagation()}
          >
            {expandedSide === 'pickup' ? (
              <PickupSheet
                draft={draft.pickupDocument}
                editableField={localEditableField}
                fieldOptions={fieldOptions}
                fieldValues={fieldValues}
                highlightMissing={highlightMissing}
                missingFields={missingFields}
                requiredMissingFields={requiredMissingFields}
                selectedSignatureLayer={selectedSignatureLayer}
                onActivateField={setLocalEditableField}
                onChangeField={onChangeField}
                onChangeSignatureLayer={onChangeSignatureLayer}
                onSelectSignatureLayer={onSelectSignatureLayer}
              />
            ) : (
              <DeliverySheet
                draft={deliveryDocument ?? draft.deliveryDocument}
                editableField={localEditableField}
                fieldOptions={fieldOptions}
                fieldValues={fieldValues}
                highlightMissing={highlightMissing}
                missingFields={missingFields}
                requiredMissingFields={requiredMissingFields}
                selectedSignatureLayer={selectedSignatureLayer}
                sourceLineIndex={(deliveryDocument ?? draft.deliveryDocument).lineItems[0]?.sourceLineIndex}
                onActivateField={setLocalEditableField}
                onChangeField={onChangeField}
                onChangeSignatureLayer={onChangeSignatureLayer}
                onSelectSignatureLayer={onSelectSignatureLayer}
              />
            )}
          </div>
        </div>
      </div>
    </div>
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
      onActivateField,
      onChangeField,
      onChangeSignatureLayer,
      onSelectSignatureLayer,
    },
    ref,
  ) {
    const viewportRef = useRef<HTMLDivElement>(null)
    const [viewportWidth, setViewportWidth] = useState(0)
    const [expandedSide, setExpandedSide] = useState<DocumentSide | null>(null)
    const [expandedDeliveryIndex, setExpandedDeliveryIndex] = useState(0)

    useEffect(() => {
      const element = viewportRef.current
      let frameId = 0

      if (!element) {
        return undefined
      }

      const updateWidth = () => {
        const nextWidth = Math.round(element.getBoundingClientRect().width)
        setViewportWidth((current) => (current === nextWidth ? current : nextWidth))
      }

      updateWidth()

      if (typeof ResizeObserver === 'undefined') {
        return undefined
      }

      const observer = new ResizeObserver(() => {
        cancelAnimationFrame(frameId)
        frameId = requestAnimationFrame(updateWidth)
      })

      observer.observe(element)

      return () => {
        cancelAnimationFrame(frameId)
        observer.disconnect()
      }
    }, [])

    if (!draft) {
      return (
        <div className="document-preview-placeholder">
          <p>正在根据当前选择解析正式单据...</p>
        </div>
      )
    }

    const deliveryDocuments =
      draft.deliveryDocuments && draft.deliveryDocuments.length > 0
        ? draft.deliveryDocuments
        : [draft.deliveryDocument]
    const gap = 24
    const baseWidth = FORMAL_SHEET_WIDTH_PX
    const sheetCount = 1 + deliveryDocuments.length
    const baseHeight = FORMAL_SHEET_HEIGHT_PX * sheetCount + gap * (sheetCount - 1)
    const fitScale = viewportWidth
      ? Math.min(1, Math.max(0.1, (viewportWidth - 24) / baseWidth))
      : 1
    const scale = zoom === 'fit' ? fitScale : Number(zoom) / 100

    return (
      <>
        <div className="document-frame">
          <div ref={viewportRef} className="document-frame__viewport document-frame__viewport--dual">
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
                  <PickupSheet
                    draft={draft.pickupDocument}
                    editableField={editableField}
                    fieldOptions={fieldOptions}
                    fieldValues={fieldValues}
                    highlightMissing={highlightMissing}
                    missingFields={missingFields}
                    requiredMissingFields={requiredMissingFields}
                    onActivateField={onActivateField}
                    onChangeField={onChangeField}
                    onChangeSignatureLayer={onChangeSignatureLayer}
                    onOpenExpanded={() => setExpandedSide('pickup')}
                    onSelectSignatureLayer={onSelectSignatureLayer}
                    selectedSignatureLayer={selectedSignatureLayer}
                  />
                  {deliveryDocuments.map((deliveryDocument, index) => (
                    <DeliverySheet
                      key={`delivery-${index}-${deliveryDocument.lineItems[0]?.sourceLineIndex ?? 'unindexed'}`}
                      draft={deliveryDocument}
                      expandContext={deliveryPreviewContext(deliveryDocument, index, deliveryDocuments.length)}
                      editableField={editableField}
                      fieldOptions={fieldOptions}
                      fieldValues={fieldValues}
                      highlightMissing={highlightMissing}
                      missingFields={missingFields}
                      requiredMissingFields={requiredMissingFields}
                      onActivateField={onActivateField}
                      onChangeField={onChangeField}
                      onChangeSignatureLayer={onChangeSignatureLayer}
                      onOpenExpanded={() => {
                        setExpandedDeliveryIndex(index)
                        setExpandedSide('delivery')
                      }}
                      onSelectSignatureLayer={onSelectSignatureLayer}
                      selectedSignatureLayer={selectedSignatureLayer}
                      sourceLineIndex={deliveryDocument.lineItems[0]?.sourceLineIndex}
                    />
                  ))}
                </div>
              </div>
            </div>
          </div>
        </div>

        {expandedSide ? (
          <ExpandedSheetDialog
            draft={draft}
            deliveryDocument={deliveryDocuments[expandedDeliveryIndex] ?? deliveryDocuments[0]}
            deliveryContext={deliveryPreviewContext(
              deliveryDocuments[expandedDeliveryIndex] ?? deliveryDocuments[0],
              expandedDeliveryIndex,
              deliveryDocuments.length,
            )}
            expandedSide={expandedSide}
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
        ) : null}
      </>
    )
  },
)

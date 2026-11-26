import { PreviewReadOnlyContext, renderStaticValue } from './documentPreviewShared'
import { normalizeBatchText } from '@trada/formdesk-domain/intake'
import { useContext, useEffect, useState } from 'react'
import { ChoiceSelectControl } from '@trada/ui/choiceSelect'
import { DateInput, TextAreaControl } from '@trada/ui/form'
import type { SignatureLayer } from '@trada/formdesk-domain/types'
import { cornerLabel, documentSideLabel, isPreviewDateValue, type DocumentPreviewProps, type DocumentSide, type EditableValueProps, type ResizeCorner, type SignatureLayerSelection } from './documentPreviewModel'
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

export function EditablePreviewValue({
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
  const readOnly = useContext(PreviewReadOnlyContext)
  if (readOnly) return renderStaticValue(displayValue)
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
        <TextAreaControl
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
        <ChoiceSelectControl showEmptyOption={false}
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

function getCanvasPoint(canvas: HTMLElement, event: Pick<PointerEvent, 'clientX' | 'clientY'>) {
  const rect = canvas.getBoundingClientRect()
  const scaleX = rect.width ? canvas.offsetWidth / rect.width : 1
  const scaleY = rect.height ? canvas.offsetHeight / rect.height : 1

  return {
    x: (event.clientX - rect.left) * scaleX,
    y: (event.clientY - rect.top) * scaleY,
  }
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

export function SignatureLayers({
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


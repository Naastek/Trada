import { useState } from 'react'
import { SelectField } from '@trada/ui/form'
import { DocumentPreview, type PreviewZoom } from '../../components/DocumentPreview'
import type { DocumentPreviewProps, DocumentSide } from '../../components/documentPreviewModel'
import { BLANK_PREVIEW_FIELD_VALUES } from './signingPresetPreviewModel'

export function SigningPresetDocumentPreview({ draft, selectedSignatureLayer, onChangeSignatureLayer, onSelectSignatureLayer }: Pick<DocumentPreviewProps, 'draft' | 'selectedSignatureLayer' | 'onChangeSignatureLayer' | 'onSelectSignatureLayer'>) {
  const [side, setSide] = useState<DocumentSide>('pickup')
  const [zoom, setZoom] = useState<PreviewZoom>('fit')
  return <div className="signing-defaults-preview" aria-label="签章默认值预览">
    <div className="signing-defaults-preview__toolbar">
      <SelectField showEmptyOption={false} label="预览单据" value={side} sortOptions={false}
        options={[{ value: 'pickup', label: '提货单' }, { value: 'delivery', label: '送货单' }]}
        onChange={(value) => {
          const nextSide = value as DocumentSide
          setSide(nextSide)
          onSelectSignatureLayer?.({ side: nextSide, id: `signing-default-preview-${nextSide}` })
        }} />
      <SelectField showEmptyOption={false} label="缩放" value={zoom} sortOptions={false}
        options={[{ value: 'fit', label: '适合窗口' }, ...['50', '75', '100', '125'].map((value) => ({ value, label: `${value}%` }))]}
        onChange={(value) => setZoom(value as PreviewZoom)} />
    </div>
    <DocumentPreview draft={draft} editableField={null} fieldOptions={{}} fieldValues={BLANK_PREVIEW_FIELD_VALUES}
      visibleSide={side} fitWithinViewport zoom={zoom} selectedSignatureLayer={selectedSignatureLayer}
      onActivateField={() => undefined} onChangeField={() => undefined}
      onChangeSignatureLayer={onChangeSignatureLayer} onSelectSignatureLayer={onSelectSignatureLayer} />
  </div>
}

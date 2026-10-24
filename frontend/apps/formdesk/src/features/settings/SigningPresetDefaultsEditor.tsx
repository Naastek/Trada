import { Field } from '@trada/ui/form'
import { getSigningPresetDefaultLayers } from '../../../shared/signingLayers'
import type { SigningPresetDefaultLayers, SigningPresetKind } from '../../../shared/types'
import { sideLabel, type DocumentSide } from '../../workspaceModel'
import { updateSigningDefaultLayer } from './signingPresetPreviewModel'

const geometryFields = [
  ['x', '横向位置'], ['y', '纵向位置'], ['width', '宽度'], ['height', '高度'], ['rotation', '角度'],
] as const

export function SigningPresetDefaultsEditor({ kind, value, onChange }: {
  kind: SigningPresetKind
  value: SigningPresetDefaultLayers
  onChange: (layers: SigningPresetDefaultLayers) => void
}) {
  const layers = value ?? getSigningPresetDefaultLayers({ kind })
  return <div className="signing-defaults-editor">
    {(['pickup', 'delivery'] as DocumentSide[]).map((side) => (
      <fieldset className="signing-defaults-editor__side" key={side}>
        <legend>{sideLabel(side)}默认参数</legend>
        {geometryFields.map(([field, label]) => <Field key={field} label={`${sideLabel(side)}${label}`} type="number"
          value={String(layers[side][field])} onChange={(input) => onChange(updateSigningDefaultLayer(layers, kind, side, field, input))} />)}
      </fieldset>
    ))}
  </div>
}

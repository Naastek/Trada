import {
  recognizeDraftFromRawInput as recognizeDomainDraft,
  type RecognitionResult,
  type RecognizeDraftOptions,
} from '@trada/formdesk-domain/autoFill'
import type { DocumentBootstrapLike, DraftFormValues } from '@trada/formdesk-domain/types'

export type { RecognitionResult, RecognizeDraftOptions }

export function recognizeDraftFromRawInput(
  bootstrap: DocumentBootstrapLike,
  currentDraft: DraftFormValues,
  rawInput: string,
  options?: RecognizeDraftOptions,
): RecognitionResult {
  return recognizeDomainDraft(bootstrap, currentDraft, rawInput, {
    recognizeProductLabels: false,
    defaultSingleVehicleKey: true,
    ...options,
  })
}

import { render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BLANK_PREVIEW_FIELD_VALUES, createBlankSigningPreviewDraft } from '../features/settings/signingPresetPreviewModel'
import { DocumentPreview } from './DocumentPreview'

describe('signing preview viewport', () => {
  afterEach(() => vi.restoreAllMocks())

  it('fits a selected sheet within both dimensions while leaving the normal dual preview intact', () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ width: 1000, height: 320 } as DOMRect)
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(320)
    const props = {
      draft: createBlankSigningPreviewDraft({ pickup: [], delivery: [] }),
      editableField: null,
      fieldOptions: {},
      fieldValues: BLANK_PREVIEW_FIELD_VALUES,
      onActivateField: vi.fn(),
      onChangeField: vi.fn(),
    }
    const { container, rerender } = render(<DocumentPreview {...props} visibleSide="pickup" fitWithinViewport />)
    expect(container.querySelectorAll('.paper-sheet')).toHaveLength(1)
    expect(screen.getByText('提货委托书（汽车自提）')).toBeInTheDocument()
    const stage = container.querySelector<HTMLElement>('.document-frame__stage')!
    expect(Number.parseFloat(stage.style.height)).toBeLessThanOrEqual(320)
    expect(Number.parseFloat(stage.style.width)).toBeLessThanOrEqual(1000)

    rerender(<DocumentPreview {...props} visibleSide="delivery" fitWithinViewport zoom="100" />)
    expect(container.querySelectorAll('.paper-sheet')).toHaveLength(1)
    expect(screen.getByText('送货单')).toBeInTheDocument()
    expect(Number.parseFloat(stage.style.width)).toBe(1080)
    rerender(<DocumentPreview {...props} />)
    expect(container.querySelectorAll('.paper-sheet')).toHaveLength(2)
  })
})

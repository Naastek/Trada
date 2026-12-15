import { useCallback, useEffect, useRef } from 'react'
import { ChevronDown, ClipboardList, FileText, Plus, X } from 'lucide-react'
import { Button, IconButton, SegmentedControl } from '@trada/ui/controls'
import { isComposingEvent, TextAreaControl } from '@trada/ui/form'
import {
  RAW_INPUT_EXAMPLE_PLACEHOLDER,
  type DraftVehicleGroup,
  type RecognitionMode,
} from '../../../../integrations/logisticsDraftWorkbench'

export interface AppliedPasteReceipt {
  matchedCount: number
  totalCount: number
  highlights: string[]
}

const RECOGNITION_MODE_OPTIONS: ReadonlyArray<{ value: RecognitionMode; label: string }> = [
  { value: 'single', label: '单车模式' },
  { value: 'multi', label: '多车模式' },
]

export function PactaPasteAccordion({
  isOpen,
  rawInputs,
  recognitionMode,
  appliedPasteReceipt,
  templateCopied,
  recognitionVehicleGroups,
  visibleMultiPasteSlots,
  maxMultiPasteSlots,
  onOpenChange,
  onRawInputChange,
  onRecognitionModeChange,
  onAddMultiPasteSlot,
  onRemoveMultiPasteSlot,
  onCopyTemplate,
  onRecognize,
  onClear,
}: {
  isOpen: boolean
  rawInputs: string[]
  recognitionMode: RecognitionMode
  appliedPasteReceipt: AppliedPasteReceipt | null
  templateCopied: boolean
  recognitionVehicleGroups: Array<DraftVehicleGroup & { isPlaceholder: boolean }>
  visibleMultiPasteSlots: number
  maxMultiPasteSlots: number
  onOpenChange: (open: boolean) => void
  onRawInputChange: (slotIndex: number, value: string) => void
  onRecognitionModeChange: (mode: RecognitionMode) => void
  onAddMultiPasteSlot: () => number | null
  onRemoveMultiPasteSlot: (vehicleOffset: number) => void
  onCopyTemplate: () => void
  onRecognize: () => void
  onClear: () => void
}) {
  const accordionRef = useRef<HTMLElement>(null)
  const barRef = useRef<HTMLDivElement>(null)
  const singleTextareaRef = useRef<HTMLTextAreaElement>(null)
  const multiTextareaRefs = useRef<Array<HTMLTextAreaElement | null>>([])

  const blurTimerRef = useRef<number | null>(null)
  const focusRafRef = useRef<number | null>(null)
  const internalPointerDownRef = useRef(false)
  const barWasOpenAtPointerDownRef = useRef(false)
  const isOpenRef = useRef(isOpen)
  const recognitionModeRef = useRef(recognitionMode)

  useEffect(() => {
    isOpenRef.current = isOpen
  }, [isOpen])

  useEffect(() => {
    recognitionModeRef.current = recognitionMode
  }, [recognitionMode])

  const clearBlurTimer = useCallback(() => {
    if (blurTimerRef.current !== null) {
      window.clearTimeout(blurTimerRef.current)
      blurTimerRef.current = null
    }
  }, [])

  const clearFocusRaf = useCallback(() => {
    if (focusRafRef.current !== null) {
      window.cancelAnimationFrame(focusRafRef.current)
      focusRafRef.current = null
    }
  }, [])

  const focusActiveTextarea = useCallback(
    (modeOverride?: RecognitionMode, multiSlotOffset = 0) => {
      const targetMode = modeOverride ?? recognitionModeRef.current
      clearBlurTimer()
      clearFocusRaf()
      focusRafRef.current = window.requestAnimationFrame(() => {
        focusRafRef.current = null
        if (!isOpenRef.current) return
        const target =
          targetMode === 'single'
            ? singleTextareaRef.current
            : (multiTextareaRefs.current[multiSlotOffset] ?? multiTextareaRefs.current[0])
        if (!target) return
        target.focus({ preventScroll: true })
        target.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
      })
    },
    [clearBlurTimer, clearFocusRaf],
  )

  const openAccordion = useCallback(
    (focusInput: boolean) => {
      clearBlurTimer()
      isOpenRef.current = true
      onOpenChange(true)
      if (focusInput) {
        focusActiveTextarea()
      }
    },
    [clearBlurTimer, onOpenChange, focusActiveTextarea],
  )

  const closeAccordion = useCallback(() => {
    clearBlurTimer()
    clearFocusRaf()
    isOpenRef.current = false
    onOpenChange(false)
  }, [clearBlurTimer, clearFocusRaf, onOpenChange])

  const scheduleBlurCollapse = useCallback(() => {
    clearBlurTimer()
    blurTimerRef.current = window.setTimeout(() => {
      blurTimerRef.current = null
      if (internalPointerDownRef.current) return
      if (accordionRef.current?.contains(document.activeElement)) return
      closeAccordion()
    }, 110)
  }, [clearBlurTimer, closeAccordion])

  useEffect(() => {
    const handleWindowPointerUp = () => {
      window.setTimeout(() => {
        internalPointerDownRef.current = false
      }, 0)
    }
    const handleDocumentPointerDown = (event: PointerEvent) => {
      if (!isOpenRef.current) return
      const target = event.target
      if (target instanceof Node && accordionRef.current && !accordionRef.current.contains(target)) {
        closeAccordion()
      }
    }
    window.addEventListener('pointerup', handleWindowPointerUp, true)
    document.addEventListener('pointerdown', handleDocumentPointerDown)
    return () => {
      clearBlurTimer()
      clearFocusRaf()
      window.removeEventListener('pointerup', handleWindowPointerUp, true)
      document.removeEventListener('pointerdown', handleDocumentPointerDown)
    }
  }, [clearBlurTimer, clearFocusRaf, closeAccordion])

  const nonEmptyRaws = rawInputs.map((item) => item.trim()).filter(Boolean)
  const totalDraftChars = nonEmptyRaws.join('').length
  const hasUnparsedDraft = totalDraftChars > 0 && !appliedPasteReceipt
  const barState: 'idle' | 'draft' | 'applied' = hasUnparsedDraft
    ? 'draft'
    : appliedPasteReceipt
      ? 'applied'
      : 'idle'
  const draftExcerpt = nonEmptyRaws[0] ? nonEmptyRaws[0].replace(/\s+/g, ' ').slice(0, 32) : ''

  const displayedMultiGroups = recognitionVehicleGroups.slice(0, visibleMultiPasteSlots)
  const isAtMaxMultiSlots = visibleMultiPasteSlots >= maxMultiPasteSlots
  const canRemoveMultiSlot = visibleMultiPasteSlots > 2

  return (
    <section
      ref={accordionRef}
      aria-label="自动识别"
      className="pacta-wb-paste-accordion"
      data-open={isOpen ? 'true' : 'false'}
      data-state={barState}
      tabIndex={-1}
      onBlurCapture={(event) => {
        const next = event.relatedTarget
        if (next instanceof Node && accordionRef.current?.contains(next)) {
          return
        }
        if (internalPointerDownRef.current) {
          return
        }
        scheduleBlurCollapse()
      }}
      onFocusCapture={(event) => {
        clearBlurTimer()
        const target = event.target instanceof HTMLElement ? event.target : null
        if (!isOpenRef.current && target?.closest('.pacta-wb-paste__bar-actions')) {
          return
        }
        if (!isOpenRef.current && !internalPointerDownRef.current) {
          openAccordion(false)
        }
      }}
      onKeyDown={(event) => {
        if (isComposingEvent(event)) return
        if (event.key === 'Escape' && isOpenRef.current) {
          event.preventDefault()
          closeAccordion()
          barRef.current?.blur()
        }
      }}
      onPointerDownCapture={(event) => {
        internalPointerDownRef.current = true
        const target = event.target instanceof HTMLElement ? event.target : null
        if (target?.closest('.pacta-wb-paste__bar') && !target.closest('.pacta-wb-paste__bar-actions')) {
          barWasOpenAtPointerDownRef.current = isOpenRef.current
        }
      }}
    >
      <div
        ref={barRef}
        aria-expanded={isOpen}
        className="pacta-wb-paste__bar"
        role="button"
        tabIndex={0}
        onClick={(event) => {
          const target = event.target instanceof HTMLElement ? event.target : null
          if (target?.closest('.pacta-wb-paste__bar-actions')) return
          if (barWasOpenAtPointerDownRef.current) {
            closeAccordion()
          } else {
            openAccordion(true)
          }
          barWasOpenAtPointerDownRef.current = false
        }}
        onKeyDown={(event) => {
          if (isComposingEvent(event)) return
          const target = event.target instanceof HTMLElement ? event.target : null
          if (target?.closest('.pacta-wb-paste__bar-actions')) return
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            openAccordion(true)
          }
        }}
      >
        <div className="pacta-wb-paste__lead">
          <ClipboardList aria-hidden="true" className="pacta-wb-paste__icon" size={15} />
          <span className="pacta-wb-paste__title">自动识别</span>
          <span className="pacta-wb-paste__desc" role={barState === 'idle' ? undefined : 'status'}>
            {barState === 'draft' ? (
              <>
                <span className="pacta-wb-paste__draft-tag">
                  未识别草稿（已保留 {totalDraftChars} 字）
                </span>
                {!isOpen ? <span>“{draftExcerpt}…” — 点击继续编辑</span> : null}
              </>
            ) : barState === 'applied' && appliedPasteReceipt ? (
              <>
                <span className="pacta-wb-paste__applied-tag">
                  已识别填入 {appliedPasteReceipt.matchedCount} 项
                </span>
                {appliedPasteReceipt.highlights.length > 0 ? (
                  <span>（{appliedPasteReceipt.highlights.join(' · ')}）— 点击查看原文</span>
                ) : (
                  <span>— 点击查看原文</span>
                )}
              </>
            ) : (
              <>
                点击展开或页面空白处按 <kbd className="pacta-wb-kbd">⌘V</kbd> /{' '}
                <kbd className="pacta-wb-kbd">Ctrl+V</kbd> 粘贴微信派车信息
              </>
            )}
          </span>
        </div>

        <div className="pacta-wb-paste__bar-actions">
          {!isOpen ? (
            <>
              <span className="pacta-wb-paste__mode-meta">
                {recognitionMode === 'multi' ? `多车模式 (${visibleMultiPasteSlots}车)` : '单车模式'}
              </span>
              {barState === 'draft' ? (
                <Button
                  className="pacta-wb-btn-compact pacta-wb-btn-accent-soft"
                  onClick={(event) => {
                    event.stopPropagation()
                    onRecognize()
                  }}
                >
                  识别填入
                </Button>
              ) : null}
              {barState !== 'idle' ? (
                <Button
                  className="pacta-wb-btn-compact pacta-wb-btn-ghost"
                  onClick={(event) => {
                    event.stopPropagation()
                    onClear()
                  }}
                >
                  清空
                </Button>
              ) : null}
              <Button
                className={
                  templateCopied
                    ? 'pacta-wb-btn-compact pacta-wb-btn-ghost pacta-wb-btn-copied'
                    : 'pacta-wb-btn-compact pacta-wb-btn-ghost'
                }
                onClick={(event) => {
                  event.stopPropagation()
                  onCopyTemplate()
                }}
              >
                {templateCopied ? '已复制模板' : '复制模板'}
              </Button>
            </>
          ) : null}
          <ChevronDown aria-hidden="true" className="pacta-wb-paste__chevron" size={14} />
        </div>
      </div>

      <div
        aria-hidden={!isOpen}
        className="pacta-wb-paste__sheet-wrap"
        inert={!isOpen ? true : undefined}
      >
        <div className="pacta-wb-paste__sheet">
          <div className="pacta-wb-paste__sheet-head">
            <div className="pacta-wb-paste__sheet-head-left">
              <SegmentedControl
                ariaLabel="识别模式"
                mode="group"
                options={RECOGNITION_MODE_OPTIONS}
                value={recognitionMode}
                onChange={(nextMode) => {
                  clearBlurTimer()
                  onRecognitionModeChange(nextMode)
                  focusActiveTextarea(nextMode, 0)
                }}
              />
              {recognitionMode === 'multi' ? (
                <Button
                  className="pacta-wb-btn-compact pacta-wb-btn-accent-soft"
                  disabled={isAtMaxMultiSlots}
                  icon={isAtMaxMultiSlots ? undefined : <Plus aria-hidden="true" size={13} />}
                  title={isAtMaxMultiSlots ? `最多支持 ${maxMultiPasteSlots} 辆车` : '新增一列车辆粘贴区'}
                  onClick={() => {
                    clearBlurTimer()
                    const nextSlotOffset = onAddMultiPasteSlot()
                    if (nextSlotOffset !== null) {
                      accordionRef.current?.focus({ preventScroll: true })
                      focusActiveTextarea('multi', nextSlotOffset)
                    }
                  }}
                >
                  {isAtMaxMultiSlots
                    ? `已达 ${maxMultiPasteSlots} 车上限`
                    : `添加车辆 (${visibleMultiPasteSlots}/${maxMultiPasteSlots})`}
                </Button>
              ) : null}
            </div>

            <div className="pacta-wb-paste__sheet-head-right">
              <Button
                className={
                  templateCopied
                    ? 'pacta-wb-btn-compact pacta-wb-btn-copied'
                    : 'pacta-wb-btn-compact'
                }
                onClick={() => {
                  clearBlurTimer()
                  onCopyTemplate()
                  focusActiveTextarea()
                }}
              >
                {templateCopied ? '已复制模板' : '复制模板'}
              </Button>
              <Button
                className="pacta-wb-btn-compact pacta-wb-btn-ghost"
                onClick={() => {
                  clearBlurTimer()
                  onClear()
                  focusActiveTextarea()
                }}
              >
                清空
              </Button>
              <Button
                className="pacta-wb-btn-compact pacta-wb-btn-ghost"
                onClick={closeAccordion}
              >
                收起
              </Button>
            </div>
          </div>

          {recognitionMode === 'single' ? (
            <div className="field pacta-wb-paste__field pacta-wb-paste__single-body">
              <TextAreaControl
                ref={singleTextareaRef}
                aria-label="原文识别"
                className="pacta-wb-raw-textarea pacta-wb-raw-textarea--single"
                placeholder={RAW_INPUT_EXAMPLE_PLACEHOLDER}
                rows={7}
                value={rawInputs[0] ?? ''}
                onChange={(event) => onRawInputChange(0, event.target.value)}
              />
            </div>
          ) : (
            <div
              className="pacta-wb-paste-multi"
              data-columns={displayedMultiGroups.length}
              role="group"
              aria-label="多车分列粘贴区"
            >
              {displayedMultiGroups.map((group, vehicleOffset) => {
                const vehicleIndex = vehicleOffset + 1
                const primaryLineIndex = group.lineIndexes[0] ?? vehicleOffset
                const slotValue = rawInputs[primaryLineIndex] ?? ''
                return (
                  <div className="pacta-wb-paste-multi__col" key={group.key}>
                    <div className="pacta-wb-paste-multi__head">
                      <div className="pacta-wb-paste-multi__title">
                        <strong>第{vehicleIndex}车</strong>
                        <span className="pacta-wb-paste-multi__status">
                          {slotValue.trim() ? '已粘贴' : '待粘贴'}
                        </span>
                      </div>
                      {vehicleOffset >= 1 ? (
                        <IconButton
                          className="pacta-wb-paste-multi__remove"
                          disabled={!canRemoveMultiSlot}
                          icon={<X aria-hidden="true" size={13} />}
                          label={
                            canRemoveMultiSlot
                              ? `移除第${vehicleIndex}车`
                              : '多车模式至少保留 2 车'
                          }
                          onClick={() => {
                            if (!canRemoveMultiSlot) return
                            clearBlurTimer()
                            accordionRef.current?.focus({ preventScroll: true })
                            onRemoveMultiPasteSlot(vehicleOffset)
                            const fallbackOffset = Math.max(0, Math.min(vehicleOffset - 1, visibleMultiPasteSlots - 2))
                            focusActiveTextarea('multi', fallbackOffset)
                          }}
                        />
                      ) : null}
                    </div>
                    <div className="field pacta-wb-paste__field">
                      <TextAreaControl
                        ref={(node) => {
                          multiTextareaRefs.current[vehicleOffset] = node
                        }}
                        aria-label={`第${vehicleIndex}车原文识别`}
                        className="pacta-wb-raw-textarea pacta-wb-raw-textarea--tall"
                        placeholder={`粘贴第${vehicleIndex}车微信派车信息…\n车号：\n车型：\n产品：\n装运数量：\n司机姓名：\n电话：\n身份证：`}
                        rows={11}
                        value={slotValue}
                        onChange={(event) => onRawInputChange(primaryLineIndex, event.target.value)}
                      />
                    </div>
                  </div>
                )
              })}
            </div>
          )}

          <div className="pacta-wb-paste__sheet-footer">
            <span className="pacta-wb-paste__footer-hint">
              {recognitionMode === 'multi'
                ? '一列对应一辆车，识别填入后自动同步下方车辆明细与合计发运量'
                : '点击面板外部自动折叠，未识别草稿自动保留不丢失；支持微信多车原文自动拆分'}
            </span>
            <div className="pacta-wb-paste__footer-actions">
              <Button
                className="pacta-wb-btn-compact pacta-wb-btn-accent-soft"
                icon={<FileText aria-hidden="true" size={14} />}
                onClick={onRecognize}
              >
                识别填入
              </Button>
            </div>
          </div>
        </div>
      </div>
    </section>
  )
}

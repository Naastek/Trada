import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import { Download, Eye, Plus, RotateCcw, Save, Sparkles, Trash2, X } from 'lucide-react'
import { Button, IconButton, SegmentedControl, TextAction } from '@trada/ui/controls'
import { FloatingPopover } from '@trada/ui/floating'
import { formatDateTime } from '@trada/ui/format'
import { DisplayField, Field, FileInput, SelectField, TextAreaField } from '@trada/ui/form'
import { ErrorState, LoadingState } from '@trada/ui/states'
import {
  ContractEditorApiError,
  type CommercialTermsScope,
  type ContractEditorApi,
  type ContractEditorBootstrap,
  type ContractEditorContract,
  type ContractEditorFileRecord,
  type ContractKind,
  type ContractRecognitionResponse,
  type Currency,
  type DocumentNature,
  type PricingMode,
} from './api'
import {
  buildSavePayload,
  COMMERCIAL_TERMS_SCOPE_OPTIONS,
  computeContractLinesTaxSummary,
  computeContractLineSubtotal,
  CONTRACT_KIND_OPTIONS,
  counterpartyFieldLabel,
  createEmptyContractForm,
  createEmptyLine,
  DEFAULT_QUANTITY_UNIT_OPTIONS,
  DOCUMENT_NATURE_OPTIONS,
  formatMoneyAmount,
  formStateFromContract,
  MAX_CONTRACT_FILE_BYTES,
  paymentTermsLabel,
  PRICE_OPTIONS,
  RECOGNITION_CONFIDENCE_LABELS,
  RECOGNITION_FIELD_LABELS,
  STANDARD_TAX_RATE_OPTIONS,
  TAX_OPTIONS,
  TRADE_TERM_OPTIONS,
  tradeTermToPriceBasis,
  type ContractFormState,
  type ContractLineDraft,
} from './model'
import './styles.css'

const BYTE_LABEL = (value: number) =>
  value < 1024 * 1024 ? `${Math.max(1, Math.ceil(value / 1024))} KB` : `${(value / (1024 * 1024)).toFixed(1)} MB`

export interface ContractEntryFormProps {
  api: ContractEditorApi
  bootstrap: ContractEditorBootstrap
  /** When provided, edits an existing Folio contract instead of creating a new one. */
  existingContract?: ContractEditorContract | null
  /** Controlled external form state (used by ContractEntryPage for drafts & silent autosave). */
  formState?: ContractFormState
  onFormStateChange?: (updater: ContractFormState | ((prev: ContractFormState) => ContractFormState)) => void
  draftId?: string | null
  readOnly?: boolean
  /** Optional external form id when submit button lives outside the form (e.g. ModalActions). */
  formId?: string
  /** Hide built-in footer actions when host renders its own submit/cancel buttons. */
  hideFooter?: boolean
  onReset?: () => void
  onSaved?: (contract: ContractEditorContract) => void
  onOpenDuplicateContract?: (duplicate: { id: string; code: string; title: string }) => void
  onSavingChange?: (saving: boolean) => void
  footerExtra?: ReactNode
}

export function ContractEntryForm({
  api,
  bootstrap,
  existingContract = null,
  formState: controlledForm,
  onFormStateChange,
  draftId = null,
  readOnly = false,
  formId: externalFormId,
  hideFooter = false,
  onReset,
  onSaved,
  onOpenDuplicateContract,
  onSavingChange,
  footerExtra,
}: ContractEntryFormProps) {
  const internalFormId = useId()
  const formId = externalFormId ?? internalFormId

  const [internalForm, setInternalForm] = useState<ContractFormState>(() =>
    existingContract ? formStateFromContract(existingContract) : createEmptyContractForm(),
  )

  useEffect(() => {
    if (controlledForm !== undefined) return
    setInternalForm(existingContract ? formStateFromContract(existingContract) : createEmptyContractForm())
  }, [existingContract, controlledForm])

  const form = controlledForm ?? internalForm
  const setForm = (updater: ContractFormState | ((prev: ContractFormState) => ContractFormState)) => {
    if (onFormStateChange) {
      onFormStateChange(updater)
    } else {
      setInternalForm(updater)
    }
  }

  const [uploading, setUploading] = useState(false)
  const [uploadError, setUploadError] = useState('')
  const [duplicateContract, setDuplicateContract] = useState<{
    id: string
    code: string
    title: string
    status?: 'active' | 'archived' | 'deleted'
  } | null>(null)
  const [duplicateProtected, setDuplicateProtected] = useState(false)
  const [recognizing, setRecognizing] = useState(false)
  const [recognition, setRecognition] = useState<ContractRecognitionResponse | null>(null)
  const [recognitionError, setRecognitionError] = useState('')
  const [recognitionAppliedFields, setRecognitionAppliedFields] = useState<Set<string>>(() => new Set())
  const [aiPopoverOpen, setAiPopoverOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [submitError, setSubmitError] = useState('')
  const [showValidation, setShowValidation] = useState(false)
  const aiAnchorRef = useRef<HTMLDivElement | null>(null)
  const recognitionAbortRef = useRef<AbortController | null>(null)

  useEffect(() => () => recognitionAbortRef.current?.abort(), [])

  const isEdit = Boolean(existingContract)
  const canSubmit = !readOnly && (isEdit ? bootstrap.permissions.canEdit : bootstrap.permissions.canCreate)
  const canUpload = !readOnly && bootstrap.permissions.canUpload
  const aiReady = Boolean(bootstrap.recognition.available && bootstrap.recognition.visionReady)

  const displayFolioCode = existingContract ? existingContract.code : bootstrap.nextCode

  const ownEntityOptions = useMemo(() => {
    const own = bootstrap.entities.filter(
      (e) => e.roles.includes('我方') || e.roles.includes('我方主体') || e.usage.includes('我方主体'),
    )
    const pool = own.length ? own : bootstrap.entities
    return pool.map((e) => ({
      value: e.id,
      label: e.taxId ? `${e.name}（${e.taxId}）` : e.name,
    }))
  }, [bootstrap.entities])

  const counterpartyOptions = useMemo(() => {
    const matchesKind = (e: (typeof bootstrap.entities)[number]) => {
      if (e.id === form.counterpartyEntityId) return true
      const subtypes = e.supplierSubtypes ?? []
      if (form.contractKind === 'purchase') {
        return e.roles.includes('供应商') && (subtypes.length === 0 || subtypes.includes('货品'))
      }
      if (form.contractKind === 'sale') {
        return e.roles.includes('客户')
      }
      if (form.contractKind === 'transport') {
        return (e.roles.includes('供应商') && subtypes.includes('物流')) || e.roles.includes('物流商')
      }
      return true
    }
    const matched = ['purchase', 'sale', 'transport'].includes(form.contractKind)
      ? bootstrap.entities.filter(matchesKind)
      : bootstrap.entities
    const pool = matched.length ? matched : bootstrap.entities
    return pool.map((e) => ({
      value: e.id,
      label: e.taxId ? `${e.name}（${e.taxId}）` : e.name,
    }))
  }, [bootstrap.entities, form.contractKind, form.counterpartyEntityId])

  const groupOptions = useMemo(
    () => bootstrap.groups.map((g) => ({ value: g.id, label: g.code ? `${g.name} · ${g.code}` : g.name })),
    [bootstrap.groups],
  )

  const productById = useMemo(
    () => new Map(bootstrap.products.map((p) => [p.id, p])),
    [bootstrap.products],
  )

  const isPerProductTerms = form.commercialTermsScope === 'per_product'

  const linesSummary = useMemo(
    () => computeContractLinesTaxSummary(form.lines, form.taxBasis, isPerProductTerms),
    [form.lines, form.taxBasis, isPerProductTerms],
  )

  const taxTag =
    linesSummary.taxBasis === 'tax_exclusive'
      ? '未税'
      : linesSummary.taxBasis === 'mixed'
        ? '含税折算'
        : '含税'

  const updateField = <K extends keyof ContractFormState>(key: K, value: ContractFormState[K]) => {
    setForm((current) => ({ ...current, [key]: value }))
  }

  const handleCounterpartyChange = (entityId: string) => {
    const entity = bootstrap.entities.find((e) => e.id === entityId)
    setForm((current) => ({
      ...current,
      counterpartyEntityId: entityId,
      customerGroupId:
        current.contractKind !== 'purchase' && !current.customerGroupId && entity?.groupIds[0]
          ? entity.groupIds[0]
          : current.customerGroupId,
    }))
  }

  const updateLine = (index: number, patch: Partial<ContractLineDraft>) => {
    setForm((current) => {
      const nextLines = current.lines.map((row, idx) => (idx === index ? { ...row, ...patch } : row))
      return { ...current, lines: nextLines }
    })
  }

  const handleProductSelect = (index: number, productId: string) => {
    const prod = productById.get(productId)
    updateLine(index, {
      productId,
      ...(prod?.packageUnit ? { quantityUnit: prod.packageUnit } : {}),
      ...(prod?.unitWeightKg != null ? { unitWeightKg: String(prod.unitWeightKg) } : {}),
    })
  }

  const addLine = () => {
    setForm((current) => ({
      ...current,
      lines: [
        ...current.lines,
        createEmptyLine({
          taxBasis: current.taxBasis || 'tax_inclusive',
          tradeTerm: current.tradeTerm,
          priceBasis: current.priceBasis || 'delivered',
          paymentDays: current.paymentDays,
        }),
      ],
    }))
  }

  const removeLine = (index: number) => {
    setForm((current) => {
      if (current.lines.length <= 1) return current
      return { ...current, lines: current.lines.filter((_, idx) => idx !== index) }
    })
  }

  const switchCommercialTermsScope = (nextScope: CommercialTermsScope) => {
    if (nextScope === form.commercialTermsScope) return
    setForm((current) => {
      if (nextScope === 'per_product') {
        return {
          ...current,
          commercialTermsScope: 'per_product',
          lines: current.lines.map((row) => ({
            ...row,
            taxBasis: row.taxBasis || current.taxBasis || 'tax_inclusive',
            tradeTerm: row.tradeTerm || current.tradeTerm,
            priceBasis: row.priceBasis || current.priceBasis || 'delivered',
            paymentDays: row.paymentDays || current.paymentDays,
          })),
        }
      }
      return { ...current, commercialTermsScope: 'unified' }
    })
  }

  const runRecognition = async (fileId: string, options: { background?: boolean } = {}) => {
    if (!aiReady) {
      if (!options.background) setRecognitionError('千问合同识别服务暂未配置，请手动填写合同信息。')
      return
    }
    recognitionAbortRef.current?.abort()
    const controller = new AbortController()
    recognitionAbortRef.current = controller
    setRecognizing(true)
    setRecognitionError('')
    try {
      const direction: 'purchase' | 'sale' = form.contractKind === 'sale' ? 'sale' : 'purchase'
      const documentType =
        form.documentNature === 'addendum'
          ? 'addendum'
          : form.documentNature === 'quotation'
            ? 'quotation'
            : 'contract'
      const res = await api.recognizeAttachment({ fileId, direction, documentType }, controller.signal)
      if (controller.signal.aborted) return
      setRecognition(res)
      setRecognitionAppliedFields(new Set())
      if (!options.background) setAiPopoverOpen(true)
    } catch (cause) {
      if (controller.signal.aborted) return
      if (!options.background) {
        setRecognitionError(cause instanceof Error ? cause.message : '合同识别失败，请稍后重试')
      }
    } finally {
      if (!controller.signal.aborted) setRecognizing(false)
    }
  }

  const handleFilesSelected = async (selectedFiles: File[]) => {
    if (!canUpload || uploading || selectedFiles.length === 0) return
    setUploadError('')
    setUploading(true)
    const hadNoFiles = form.files.length === 0
    let firstUploadedId: string | null = null
    try {
      for (const file of selectedFiles) {
        if (file.size === 0) {
          setUploadError('文件不能为空')
          continue
        }
        if (file.size > MAX_CONTRACT_FILE_BYTES) {
          setUploadError('单个合同文件不能超过 10 MB')
          continue
        }
        const uploaded = await api.uploadAttachment(file)
        if (!firstUploadedId) firstUploadedId = uploaded.file.id
        if (uploaded.duplicateContract) {
          setDuplicateContract(uploaded.duplicateContract)
          setDuplicateProtected(false)
        } else if (uploaded.duplicateProtected) {
          setDuplicateContract(null)
          setDuplicateProtected(true)
        }
        setForm((current) => {
          if (current.files.some((f) => f.id === uploaded.file.id)) return current
          const nextTitle =
            !current.title.trim() && hadNoFiles
              ? uploaded.file.fileName.replace(/\.[^.]+$/, '')
              : current.title
          return {
            ...current,
            title: nextTitle,
            files: [...current.files, uploaded.file],
          }
        })
      }
      if (hadNoFiles && firstUploadedId && aiReady) {
        void runRecognition(firstUploadedId, { background: true })
      }
    } catch (cause) {
      setUploadError(cause instanceof Error ? cause.message : '合同附件上传失败，请重试')
    } finally {
      setUploading(false)
    }
  }

  const removeFile = (fileId: string) => {
    setForm((current) => ({ ...current, files: current.files.filter((f) => f.id !== fileId) }))
  }

  const openAttachment = async (file: ContractEditorFileRecord, inline: boolean) => {
    try {
      const blob = await api.downloadAttachment(file.id, inline)
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      if (inline) {
        link.target = '_blank'
        link.rel = 'noreferrer'
      } else {
        link.download = file.fileName
      }
      document.body.append(link)
      link.click()
      link.remove()
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000)
    } catch (cause) {
      setUploadError(cause instanceof Error ? cause.message : '无法打开附件，请重试')
    }
  }

  const mergeTitleWithContractNumber = (currentTitle: string, contractNumber: string): string => {
    const trimmedTitle = currentTitle.trim()
    const trimmedNo = contractNumber.trim()
    if (!trimmedNo) return trimmedTitle
    if (!trimmedTitle) return trimmedNo
    const normTitle = trimmedTitle.normalize('NFKC').replace(/[\s()（）]+/g, '').toLowerCase()
    const normNo = trimmedNo.normalize('NFKC').replace(/[\s()（）]+/g, '').toLowerCase()
    if (normTitle.includes(normNo)) return trimmedTitle
    return `${trimmedTitle} ${trimmedNo}`
  }

  const applyRecognizedField = (fieldKey: string, value: string) => {
    setForm((current) => {
      const next = { ...current }
      const firstLine = current.lines[0] ?? createEmptyLine()
      const updateFirstLine = (patch: Partial<ContractLineDraft>) => {
        const rest = current.lines.slice(1)
        next.lines = [{ ...firstLine, ...patch }, ...rest]
      }
      if (fieldKey === 'contractTitle') next.title = value
      else if (fieldKey === 'contractNumber') next.title = mergeTitleWithContractNumber(current.title, value)
      else if (fieldKey === 'signedDate') next.signedDate = value
      else if (fieldKey === 'effectiveDate' || fieldKey === 'executionStartDate') next.effectiveDate = value
      else if (fieldKey === 'expiryDate' || fieldKey === 'executionEndDate') next.expiryDate = value
      else if (fieldKey === 'currency' && ['CNY', 'USD', 'HKD', 'EUR'].includes(value)) next.currency = value as Currency
      else if (fieldKey === 'taxBasis' && (value === 'tax_inclusive' || value === 'tax_exclusive')) next.taxBasis = value
      else if (fieldKey === 'priceBasis' && (value === 'delivered' || value === 'ex_works')) next.priceBasis = value
      else if (fieldKey === 'paymentDays') next.paymentDays = value
      else if (fieldKey === 'quantity') updateFirstLine({ quantity: value })
      else if (fieldKey === 'quantityUnit') updateFirstLine({ quantityUnit: value })
      else if (fieldKey === 'unitPrice') updateFirstLine({ pricingMode: 'unit_price', unitPrice: value })
      else if (fieldKey === 'totalAmount') updateFirstLine({ pricingMode: 'total_amount', totalAmount: value })
      else if (fieldKey === 'taxRate') updateFirstLine({ taxRate: value })
      return next
    })
    setRecognitionAppliedFields((prev) => new Set(prev).add(fieldKey))
  }

  const applyAllRecognition = () => {
    if (!recognition) return
    const fields = recognition.recognition.fields
    const applied = new Set<string>(recognitionAppliedFields)
    setForm((current) => {
      const next = { ...current }
      const firstLine = { ...(current.lines[0] ?? createEmptyLine()) }
      let lineTouched = false

      const recognizedTitle = fields.contractTitle.value?.trim() ?? ''
      const recognizedNumber = fields.contractNumber.value?.trim() ?? ''
      if (recognizedTitle && recognizedNumber) {
        next.title = mergeTitleWithContractNumber(recognizedTitle, recognizedNumber)
        applied.add('contractTitle')
        applied.add('contractNumber')
      } else if (recognizedTitle) {
        next.title = recognizedTitle
        applied.add('contractTitle')
      } else if (recognizedNumber) {
        next.title = recognizedNumber
        applied.add('contractNumber')
      }
      if (recognition.matches.ownEntityId) { next.ownEntityId = recognition.matches.ownEntityId; applied.add('ownEntityName') }
      if (recognition.matches.counterpartyEntityId) { next.counterpartyEntityId = recognition.matches.counterpartyEntityId; applied.add('counterpartyName') }
      if (recognition.matches.customerGroupId && !next.customerGroupId) next.customerGroupId = recognition.matches.customerGroupId
      if (fields.signedDate.value) { next.signedDate = fields.signedDate.value; applied.add('signedDate') }
      if (fields.effectiveDate.value || fields.executionStartDate.value) {
        next.effectiveDate = fields.effectiveDate.value ?? fields.executionStartDate.value ?? ''
        applied.add('effectiveDate')
      }
      if (fields.expiryDate.value || fields.executionEndDate.value) {
        next.expiryDate = fields.expiryDate.value ?? fields.executionEndDate.value ?? ''
        applied.add('expiryDate')
      }
      if (fields.currency.value && ['CNY', 'USD', 'HKD', 'EUR'].includes(fields.currency.value)) {
        next.currency = fields.currency.value as Currency
        applied.add('currency')
      }
      if (fields.taxBasis.value === 'tax_inclusive' || fields.taxBasis.value === 'tax_exclusive') {
        next.taxBasis = fields.taxBasis.value
        applied.add('taxBasis')
      }
      if (fields.priceBasis.value === 'delivered' || fields.priceBasis.value === 'ex_works') {
        next.priceBasis = fields.priceBasis.value
        applied.add('priceBasis')
      }
      if (fields.paymentDays.value) { next.paymentDays = fields.paymentDays.value; applied.add('paymentDays') }
      if (fields.quantity.value) { firstLine.quantity = fields.quantity.value; lineTouched = true; applied.add('quantity') }
      if (fields.quantityUnit.value) { firstLine.quantityUnit = fields.quantityUnit.value; lineTouched = true; applied.add('quantityUnit') }
      if (fields.unitPrice.value) {
        firstLine.pricingMode = 'unit_price'
        firstLine.unitPrice = fields.unitPrice.value
        lineTouched = true
        applied.add('unitPrice')
      } else if (fields.totalAmount.value) {
        firstLine.pricingMode = 'total_amount'
        firstLine.totalAmount = fields.totalAmount.value
        lineTouched = true
        applied.add('totalAmount')
      }
      if (fields.taxRate.value) { firstLine.taxRate = fields.taxRate.value; lineTouched = true; applied.add('taxRate') }
      if (lineTouched) {
        next.lines = [firstLine, ...current.lines.slice(1)]
      }
      return next
    })
    setRecognitionAppliedFields(applied)
    setAiPopoverOpen(false)
  }

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!canSubmit || saving) return
    setShowValidation(true)
    setSubmitError('')

    if (!form.ownEntityId) {
      setSubmitError('请选择我方主体。')
      return
    }
    if (!form.counterpartyEntityId) {
      setSubmitError(`请选择${counterpartyFieldLabel(form.contractKind)}。`)
      return
    }
    if (form.effectiveDate && form.expiryDate && form.expiryDate < form.effectiveDate) {
      setSubmitError('到期日期不能早于生效日期。')
      return
    }

    const payload = buildSavePayload(form, {
      draftId: !isEdit ? draftId : null,
      expectedVersion: existingContract?.version,
      includeStatus: isEdit,
    })

    setSaving(true)
    onSavingChange?.(true)
    try {
      const res = existingContract
        ? await api.updateContract(existingContract.id, payload)
        : await api.createContract(payload)
      setShowValidation(false)
      setDuplicateContract(null)
      setRecognition(null)
      onSaved?.(res.contract)
    } catch (cause) {
      setSubmitError(
        cause instanceof ContractEditorApiError || cause instanceof Error
          ? cause.message
          : '合同保存失败，请检查输入后重试',
      )
    } finally {
      setSaving(false)
      onSavingChange?.(false)
    }
  }

  const recognizedEntries = useMemo(() => {
    if (!recognition) return []
    return (Object.entries(recognition.recognition.fields) as Array<
      [keyof ContractRecognitionResponse['recognition']['fields'], ContractRecognitionResponse['recognition']['fields'][keyof ContractRecognitionResponse['recognition']['fields']]]
    >).filter(([key, field]) => Boolean(field?.value) && key !== 'orderReference')
  }, [recognition])

  const unitOptionsFor = (currentUnit: string) => {
    if (!currentUnit || DEFAULT_QUANTITY_UNIT_OPTIONS.some((o) => o.value === currentUnit)) {
      return DEFAULT_QUANTITY_UNIT_OPTIONS
    }
    return [{ value: currentUnit, label: currentUnit }, ...DEFAULT_QUANTITY_UNIT_OPTIONS]
  }

  const taxRateOptionsFor = (currentRate: string) => {
    if (!currentRate || STANDARD_TAX_RATE_OPTIONS.some((o) => o.value === currentRate)) {
      return STANDARD_TAX_RATE_OPTIONS
    }
    return [{ value: currentRate, label: `${currentRate}%` }, ...STANDARD_TAX_RATE_OPTIONS]
  }

  return (
    <form id={formId} className="trada-contract-entry" noValidate onSubmit={(e) => void handleSubmit(e)}>
      {submitError ? (
        <ErrorState message={submitError} action={<Button onClick={() => setSubmitError('')}>关闭</Button>} />
      ) : null}

      <div className="trada-contract-entry__top-grid">
        <fieldset className="trada-contract-entry__section">
          <legend>合同附件</legend>
          <div className="trada-contract-entry__upload">
            <FileInput
              label="上传合同附件"
              multiple
              accept="application/pdf,image/png,image/jpeg"
              formats={['PDF', 'PNG', 'JPG']}
              placeholder=""
              instruction="选择、拖拽或粘贴文件"
              description="支持正式合同、框架合同、补充协议或报价单（单文件 ≤ 10 MB），首份上传后自动后台 AI 识别"
              disabled={!canUpload || uploading || saving}
              onFilesSelect={(files) => void handleFilesSelected(files)}
            />
            <div className="trada-contract-entry__ai-bar">
              <div ref={aiAnchorRef} className="trada-contract-entry__ai-trigger">
                <Button
                  type="button"
                  aria-label="AI 识别上传文件"
                  disabled={!canSubmit || recognizing || form.files.length === 0 || !aiReady}
                  icon={<Sparkles aria-hidden="true" size={15} />}
                  variant={recognitionError ? 'primary' : 'secondary'}
                  onClick={() => {
                    const first = form.files[0]
                    if (first) void runRecognition(first.id)
                  }}
                >
                  {recognizing ? '正在识别…' : recognitionError ? '重新识别' : recognition ? '再次识别' : 'AI 识别'}
                </Button>
                {recognition ? (
                  <Button
                    type="button"
                    variant={!aiPopoverOpen ? 'primary' : 'secondary'}
                    aria-expanded={aiPopoverOpen}
                    onClick={() => setAiPopoverOpen((open) => !open)}
                  >
                    {aiPopoverOpen ? '收起识别结果' : '查看识别结果'}
                  </Button>
                ) : null}
              </div>
              {!aiReady ? <span className="trada-contract-entry__ai-muted">识别服务暂不可用</span> : null}
            </div>
            {uploading ? <LoadingState message="正在上传合同附件…" /> : null}
            {uploadError ? <ErrorState message={uploadError} /> : null}
            {recognitionError ? <ErrorState message={recognitionError} /> : null}
            {duplicateContract ? (
              <div className="trada-contract-entry__duplicate" role="status">
                <span>
                  {duplicateContract.status === 'deleted' ? (
                    <>
                      「已删除」回收站中存在相同原件的合同 <strong>{duplicateContract.code}</strong>（{duplicateContract.title}），可直接恢复，或继续保存为新合同
                    </>
                  ) : (
                    <>
                      检测到相同文件已归档为合同 <strong>{duplicateContract.code}</strong>（{duplicateContract.title}）
                    </>
                  )}
                </span>
                {onOpenDuplicateContract ? (
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={() => onOpenDuplicateContract(duplicateContract)}
                  >
                    {duplicateContract.status === 'deleted' ? '查看/恢复原合同' : '打开已有合同'}
                  </Button>
                ) : null}
              </div>
            ) : duplicateProtected ? (
              <div className="trada-contract-entry__duplicate" role="status">
                <span>系统内已存在相同原件的有效合同（不在当前账号查看范围内）</span>
              </div>
            ) : null}
            {form.files.length > 0 ? (
              <div className="trada-contract-entry__file-list">
                {form.files.map((file) => (
                  <article className="trada-contract-entry__file-item" key={file.id}>
                    <div className="trada-contract-entry__file-meta">
                      <strong>{file.fileName}</strong>
                      <span>{BYTE_LABEL(file.byteSize)}</span>
                    </div>
                    <div className="trada-contract-entry__file-actions">
                      {aiReady && canSubmit ? (
                        <TextAction
                          disabled={recognizing || saving}
                          icon={<Sparkles size={14} />}
                          onClick={() => void runRecognition(file.id)}
                        >
                          AI 识别
                        </TextAction>
                      ) : null}
                      <TextAction icon={<Eye size={14} />} onClick={() => void openAttachment(file, true)}>
                        预览
                      </TextAction>
                      <TextAction icon={<Download size={14} />} onClick={() => void openAttachment(file, false)}>
                        下载
                      </TextAction>
                      {canSubmit ? (
                        <TextAction danger icon={<Trash2 size={14} />} onClick={() => removeFile(file.id)}>
                          移除
                        </TextAction>
                      ) : null}
                    </div>
                  </article>
                ))}
              </div>
            ) : null}
          </div>

          <FloatingPopover
            open={aiPopoverOpen && Boolean(recognition)}
            onClose={() => setAiPopoverOpen(false)}
            anchorRef={aiAnchorRef}
            placement="bottom-start"
            width="auto"
            mobileSheet
            role="dialog"
            label="AI 识别结果"
            className="trada-contract-entry__ai-popover"
          >
            <div className="trada-contract-entry__ai-popover-head">
              <strong>AI 合同识别结果</strong>
              <Button type="button" variant="secondary" icon={<X size={14} />} onClick={() => setAiPopoverOpen(false)}>
                关闭
              </Button>
            </div>
            {recognition ? (
              <>
                <div className="trada-contract-entry__ai-summary">
                  <span>共提取 {recognizedEntries.length} 项字段</span>
                  <Button type="button" variant="primary" onClick={applyAllRecognition}>
                    全部填入
                  </Button>
                </div>
                {recognition.recognition.warnings.length > 0 ? (
                  <div className="trada-contract-entry__ai-warnings">
                    <strong>需核对</strong>
                    <ul>
                      {recognition.recognition.warnings.map((w) => (
                        <li key={w}>{w}</li>
                      ))}
                    </ul>
                  </div>
                ) : null}
                <div className="trada-contract-entry__ai-list">
                  {recognizedEntries.map(([key, field]) => {
                    const applied = recognitionAppliedFields.has(key)
                    return (
                      <div className="trada-contract-entry__ai-row" key={key}>
                        <div className="trada-contract-entry__ai-row-info">
                          <span>
                            {RECOGNITION_FIELD_LABELS[key]} · {RECOGNITION_CONFIDENCE_LABELS[field.confidence]}
                          </span>
                          <strong>{field.value}</strong>
                          {field.sourceText ? <q>{field.sourceText}</q> : null}
                        </div>
                        {key !== 'ownEntityName' &&
                        key !== 'ownEntityTaxId' &&
                        key !== 'counterpartyName' &&
                        key !== 'counterpartyTaxId' ? (
                          <Button
                            type="button"
                            variant="secondary"
                            disabled={applied}
                            onClick={() => field.value && applyRecognizedField(key, field.value)}
                          >
                            {applied ? '已填入' : '填入'}
                          </Button>
                        ) : null}
                      </div>
                    )
                  })}
                </div>
              </>
            ) : null}
          </FloatingPopover>
        </fieldset>

        <fieldset className="trada-contract-entry__section">
          <legend>签约信息</legend>
          <div className="trada-contract-entry__signing-rows">
            <div className="trada-contract-entry__signing-row trada-contract-entry__signing-row--basic">
              <DisplayField label="Folio 编号" value={displayFolioCode} />
              <Field
                label="合同名称"
                placeholder="请填写合同名称或对方合同号"
                value={form.title}
                disabled={!canSubmit || saving}
                onChange={(v) => updateField('title', v)}
              />
              <SelectField
                label="合同类型"
                required
                options={CONTRACT_KIND_OPTIONS}
                value={form.contractKind}
                disabled={!canSubmit || saving}
                onChange={(v) => updateField('contractKind', (v as ContractKind) || 'purchase')}
                sortOptions={false}
              />
              <SelectField
                label="合同种类"
                options={DOCUMENT_NATURE_OPTIONS}
                value={form.documentNature}
                disabled={!canSubmit || saving}
                onChange={(v) => updateField('documentNature', (v as DocumentNature) || 'formal')}
                sortOptions={false}
              />
            </div>

            {existingContract ? (
              <div className="trada-contract-entry__signing-row trada-contract-entry__signing-row--parties">
                <DisplayField
                  label="添加时间"
                  value={formatDateTime(existingContract.createdAt, { timeZone: 'Asia/Shanghai' })}
                />
                <DisplayField
                  label="添加用户"
                  value={existingContract.createdByDisplayName?.trim() || '—'}
                />
              </div>
            ) : null}

            <div className="trada-contract-entry__signing-row trada-contract-entry__signing-row--parties">
              <SelectField
                label="我方主体"
                required
                highlight={showValidation && !form.ownEntityId}
                options={ownEntityOptions}
                value={form.ownEntityId}
                disabled={!canSubmit || saving}
                onChange={(v) => updateField('ownEntityId', v)}
              />
              <SelectField
                label={counterpartyFieldLabel(form.contractKind)}
                required
                highlight={showValidation && !form.counterpartyEntityId}
                options={counterpartyOptions}
                value={form.counterpartyEntityId}
                disabled={!canSubmit || saving}
                onChange={handleCounterpartyChange}
              />
            </div>

            <div className="trada-contract-entry__signing-row trada-contract-entry__signing-row--dates">
              <Field
                label="签署日期"
                type="date"
                value={form.signedDate}
                disabled={!canSubmit || saving}
                onChange={(v) => updateField('signedDate', v)}
              />
              <Field
                label="生效日期"
                type="date"
                value={form.effectiveDate}
                disabled={!canSubmit || saving}
                onChange={(v) => updateField('effectiveDate', v)}
              />
              <Field
                label="到期日期"
                type="date"
                value={form.expiryDate}
                disabled={!canSubmit || saving}
                onChange={(v) => updateField('expiryDate', v)}
              />
            </div>
          </div>
        </fieldset>
      </div>

      <fieldset className="trada-contract-entry__section">
        <legend>产品明细</legend>
        <div className="trada-contract-entry__lines">
          {form.lines.map((row, index) => {
            const selectedElsewhere = new Set(
              form.lines.filter((_, i) => i !== index).map((item) => item.productId).filter(Boolean),
            )
            const productOptions = bootstrap.products
              .filter((p) => !selectedElsewhere.has(p.id) || p.id === row.productId)
              .map((p) => ({
                value: p.id,
                label: [p.name, p.specification].filter(Boolean).join(' · '),
              }))
            const subtotal = computeContractLineSubtotal(row)
            return (
              <div className="trada-contract-entry__line-item" key={row.key}>
                <div className={`trada-contract-entry__line-row${form.lines.length > 1 ? ' has-remove' : ''}`}>
                  <SelectField
                    label={`产品 ${index + 1}`}
                    options={productOptions}
                    emptyLabel="请选择产品"
                    value={row.productId}
                    disabled={!canSubmit || saving}
                    onChange={(v) => handleProductSelect(index, v)}
                    wrapOptionLabels
                  />
                  <Field
                    label="数量"
                    inputMode="decimal"
                    placeholder="留空即框架"
                    value={row.quantity}
                    disabled={!canSubmit || saving}
                    onChange={(v) => updateLine(index, { quantity: v })}
                  />
                  <SelectField
                    label="数量单位"
                    options={unitOptionsFor(row.quantityUnit)}
                    value={row.quantityUnit}
                    disabled={!canSubmit || saving}
                    onChange={(v) => updateLine(index, { quantityUnit: v })}
                    sortOptions={false}
                  />
                  <Field
                    label="单包净重(kg)"
                    inputMode="decimal"
                    placeholder="自动带出"
                    value={row.unitWeightKg}
                    disabled={!canSubmit || saving}
                    onChange={(v) => updateLine(index, { unitWeightKg: v })}
                  />
                  <SelectField
                    label="计价方式"
                    options={[
                      { value: 'unit_price', label: '按单价' },
                      { value: 'total_amount', label: '按总价' },
                    ]}
                    value={row.pricingMode}
                    disabled={!canSubmit || saving}
                    onChange={(v) => updateLine(index, { pricingMode: (v as PricingMode) || 'unit_price' })}
                    sortOptions={false}
                  />
                  {row.pricingMode === 'total_amount' ? (
                    <Field
                      label="行总价"
                      inputMode="decimal"
                      placeholder="留空待报价"
                      value={row.totalAmount}
                      disabled={!canSubmit || saving}
                      onChange={(v) => updateLine(index, { totalAmount: v })}
                    />
                  ) : (
                    <Field
                      label="单价"
                      inputMode="decimal"
                      placeholder="留空待报价"
                      value={row.unitPrice}
                      disabled={!canSubmit || saving}
                      onChange={(v) => updateLine(index, { unitPrice: v })}
                    />
                  )}
                  <SelectField
                    label="增值税率"
                    options={taxRateOptionsFor(row.taxRate)}
                    emptyLabel="选填"
                    value={row.taxRate}
                    disabled={!canSubmit || saving}
                    onChange={(v) => updateLine(index, { taxRate: v })}
                    sortOptions={false}
                  />
                  <div className="trada-contract-entry__line-subtotal" aria-label={`产品 ${index + 1} 行小计`}>
                    <span>行小计</span>
                    <strong>{subtotal !== null ? formatMoneyAmount(subtotal, form.currency) : '—'}</strong>
                  </div>
                  {form.lines.length > 1 && canSubmit ? (
                    <div className="trada-contract-entry__line-remove">
                      <IconButton
                        danger
                        disabled={saving}
                        label={`移除产品 ${index + 1}`}
                        icon={<Trash2 aria-hidden="true" size={15} />}
                        onClick={() => removeLine(index)}
                      />
                    </div>
                  ) : null}
                </div>

                {isPerProductTerms ? (
                  <div className="trada-contract-entry__line-terms" aria-label={`产品 ${index + 1} 商业条款`}>
                    <SelectField
                      label="当前报价是否含税"
                      options={TAX_OPTIONS}
                      value={row.taxBasis || form.taxBasis || 'tax_inclusive'}
                      disabled={!canSubmit || saving}
                      onChange={(v) => updateLine(index, { taxBasis: v })}
                      sortOptions={false}
                    />
                    <SelectField
                      label="贸易术语"
                      emptyLabel="选填，如 DDP / FOB / EXW"
                      options={TRADE_TERM_OPTIONS}
                      value={row.tradeTerm}
                      disabled={!canSubmit || saving}
                      onChange={(v) => {
                        const derived = tradeTermToPriceBasis(v)
                        updateLine(index, { tradeTerm: v, ...(derived ? { priceBasis: derived } : {}) })
                      }}
                      sortOptions={false}
                    />
                    <SelectField
                      label="报价交付方式"
                      options={PRICE_OPTIONS}
                      value={row.priceBasis || form.priceBasis || 'delivered'}
                      disabled={!canSubmit || saving}
                      onChange={(v) => updateLine(index, { priceBasis: v })}
                      sortOptions={false}
                    />
                    <Field
                      label={paymentTermsLabel(form.contractKind)}
                      inputMode="numeric"
                      value={row.paymentDays}
                      disabled={!canSubmit || saving}
                      onChange={(v) => updateLine(index, { paymentDays: v })}
                    />
                  </div>
                ) : null}
              </div>
            )
          })}
        </div>

        <div className="trada-contract-entry__products-footer">
          {canSubmit ? (
            <Button
              type="button"
              disabled={saving || form.lines.length >= 50 || form.lines.some((row) => !row.productId)}
              icon={<Plus size={15} />}
              variant="secondary"
              onClick={addLine}
            >
              增加产品
            </Button>
          ) : <span />}

          {linesSummary.pricedLineCount > 0 ? (
            <div className="trada-contract-entry__total-box" role="status" aria-live="polite">
              {linesSummary.total !== null ? (
                <>
                  <span>预计合同总额（{taxTag}）</span>
                  <strong>{formatMoneyAmount(linesSummary.total, form.currency)}</strong>
                  {linesSummary.taxBasis === 'mixed' && linesSummary.taxExclusiveTotal !== null ? (
                    <small>未税 {formatMoneyAmount(linesSummary.taxExclusiveTotal, form.currency)}</small>
                  ) : null}
                </>
              ) : (
                <span>预计合同总额（含税/未税混合，补齐税率后自动折算）</span>
              )}
            </div>
          ) : null}
        </div>
      </fieldset>

      <div className="trada-contract-entry__bottom-grid">
        <fieldset className="trada-contract-entry__section">
          <legend>商业条款</legend>
          <div className="trada-contract-entry__commercial-header">
            <SegmentedControl
              ariaLabel="商业条款适用方式"
              mode="group"
              options={COMMERCIAL_TERMS_SCOPE_OPTIONS}
              value={form.commercialTermsScope}
              onChange={(next) => switchCommercialTermsScope(next as CommercialTermsScope)}
            />
          </div>
          <div className="trada-contract-entry__commercial-grid">
            <SelectField
              label="币种"
              options={(bootstrap.currencies?.length ? bootstrap.currencies : ['CNY', 'USD', 'EUR']).map((c) => ({ value: c, label: c }))}
              value={form.currency}
              disabled={!canSubmit || saving}
              onChange={(v) => updateField('currency', (v as Currency) || 'CNY')}
              sortOptions={false}
            />
            {isPerProductTerms ? (
              <p className="trada-contract-entry__commercial-hint">
                币种保持整份合同统一；含税口径、贸易术语、交付方式与账期请在上方「产品明细」逐行设置。
              </p>
            ) : (
              <>
                <SelectField
                  label="当前报价是否含税"
                  options={TAX_OPTIONS}
                  value={form.taxBasis}
                  disabled={!canSubmit || saving}
                  onChange={(v) => updateField('taxBasis', v)}
                  sortOptions={false}
                />
                <SelectField
                  label="贸易术语"
                  emptyLabel="选填，如 DDP / FOB / EXW"
                  options={TRADE_TERM_OPTIONS}
                  value={form.tradeTerm}
                  disabled={!canSubmit || saving}
                  onChange={(v) => {
                    const derived = tradeTermToPriceBasis(v)
                    setForm((current) => ({
                      ...current,
                      tradeTerm: v,
                      ...(derived ? { priceBasis: derived } : {}),
                    }))
                  }}
                  sortOptions={false}
                />
                <SelectField
                  label="报价交付方式"
                  options={PRICE_OPTIONS}
                  value={form.priceBasis}
                  disabled={!canSubmit || saving}
                  onChange={(v) => updateField('priceBasis', v)}
                  sortOptions={false}
                />
                <Field
                  label={paymentTermsLabel(form.contractKind)}
                  inputMode="numeric"
                  value={form.paymentDays}
                  disabled={!canSubmit || saving}
                  onChange={(v) => updateField('paymentDays', v)}
                />
              </>
            )}
          </div>
        </fieldset>

        <fieldset className="trada-contract-entry__section">
          <legend>补充信息（选填）</legend>
          <div className="trada-contract-entry__supplemental-grid">
            <SelectField
              label="往来集团"
              emptyLabel="选填，选择相对方自动带出"
              options={groupOptions}
              value={form.customerGroupId}
              disabled={!canSubmit || saving}
              onChange={(v) => updateField('customerGroupId', v)}
            />
            {isEdit ? (
              <SelectField
                label="资料状态"
                options={[
                  { value: 'active', label: '正常' },
                  { value: 'archived', label: '归档' },
                ]}
                value={form.status}
                disabled={!canSubmit || saving}
                onChange={(v) => updateField('status', v === 'archived' ? 'archived' : 'active')}
                sortOptions={false}
              />
            ) : null}
            <TextAreaField
              label="备注"
              rows={2}
              placeholder="可填写补充约定、交货要求或审核说明"
              value={form.notes}
              disabled={!canSubmit || saving}
              onChange={(v) => updateField('notes', v)}
            />
          </div>
        </fieldset>
      </div>

      {!hideFooter && canSubmit ? (
        <div className="trada-contract-entry__footer">
          {!isEdit && onReset ? (
            <Button
              type="button"
              variant="secondary"
              icon={<RotateCcw size={14} />}
              className="trada-contract-entry__reset-btn"
              disabled={saving || uploading}
              onClick={onReset}
            >
              清空重填
            </Button>
          ) : null}
          {footerExtra}
          <Button
            type="submit"
            variant="primary"
            icon={<Save size={15} />}
            loading={saving}
            loadingLabel="正在保存…"
            disabled={uploading}
          >
            {isEdit ? '保存合同修改' : '保存合同'}
          </Button>
        </div>
      ) : null}
    </form>
  )
}

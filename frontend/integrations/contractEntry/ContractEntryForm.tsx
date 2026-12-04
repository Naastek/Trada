import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import { Download, Eye, GitBranch, Layers, Plus, RotateCcw, Save, Sparkles, Trash2, X } from 'lucide-react'
import { Checkbox } from '@trada/ui/checkbox'
import { Button, IconButton, SegmentedControl, TextAction } from '@trada/ui/controls'
import { FloatingPopover } from '@trada/ui/floating'
import { formatDateTime, formatDecimal } from '@trada/ui/format'
import { DisplayField, Field, FileInput, SelectField, TextAreaField } from '@trada/ui/form'
import { ErrorState, LoadingState } from '@trada/ui/states'
import {
  ContractEditorApiError,
  type AddendumMode,
  type CommercialTermsScope,
  type ContractEditorApi,
  type ContractEditorBootstrap,
  type ContractEditorContract,
  type ContractEditorFileRecord,
  type ContractHierarchyPreview,
  type ContractKind,
  type ContractRecognitionResponse,
  type Currency,
  type DocumentNature,
  type ParentOverrideImpactReport,
  type PaymentAnchor,
  type PricingMode,
  type SettlementCycle,
} from './api'
import {
  ADDENDUM_MODE_OPTIONS,
  buildSavePayload,
  COMMERCIAL_TERMS_SCOPE_OPTIONS,
  computeContractLinesTaxSummary,
  computeContractLineSubtotal,
  computeParentTermDiffs,
  CONTRACT_KIND_OPTIONS,
  counterpartyFieldLabel,
  createEmptyContractForm,
  createEmptyLine,
  DEFAULT_QUANTITY_UNIT_OPTIONS,
  DOCUMENT_NATURE_OPTIONS,
  formatFormScheduleSummary,
  formatMoneyAmount,
  formStateFromContract,
  MAX_CONTRACT_FILE_BYTES,
  MONTH_DAY_OPTIONS,
  PAYMENT_ANCHOR_OPTIONS,
  paymentTermsLabel,
  PRICE_OPTIONS,
  RECOGNITION_CONFIDENCE_LABELS,
  RECOGNITION_FIELD_LABELS,
  SETTLEMENT_CYCLE_OPTIONS,
  STANDARD_TAX_RATE_OPTIONS,
  TAX_OPTIONS,
  TRADE_TERM_OPTIONS,
  tradeTermToPriceBasis,
  WEEKDAY_DAY_OPTIONS,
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
  const [parentChangeNotice, setParentChangeNotice] = useState('')
  const [showValidation, setShowValidation] = useState(false)
  const [hierarchyPreview, setHierarchyPreview] = useState<ContractHierarchyPreview | null>(null)
  const [hierarchyLoading, setHierarchyLoading] = useState(false)
  const [overrideImpact, setOverrideImpact] = useState<ParentOverrideImpactReport | null>(null)
  const [overrideImpactLoading, setOverrideImpactLoading] = useState(false)
  const aiAnchorRef = useRef<HTMLDivElement | null>(null)
  const recognitionAbortRef = useRef<AbortController | null>(null)

  useEffect(() => () => recognitionAbortRef.current?.abort(), [])

  const isEdit = Boolean(existingContract)
  const canSubmit = !readOnly && (isEdit ? bootstrap.permissions.canEdit : bootstrap.permissions.canCreate)
  const canUpload = !readOnly && bootstrap.permissions.canUpload
  const aiReady = Boolean(bootstrap.recognition.available && bootstrap.recognition.visionReady)

  const displayFolioCode = existingContract ? existingContract.code : bootstrap.nextCode

  const parentContractOptions = useMemo(() => {
    const candidates = bootstrap.parentContracts ?? []
    return candidates
      .filter((c) => {
        if (existingContract && c.id === existingContract.id) return false
        if (c.contractKind !== form.contractKind) return false
        if (c.id === form.parentContractId) return true
        if (c.status !== 'active') return false
        return c.depth < (c.maxDepth || 3)
      })
      .map((c) => ({
        value: c.id,
        label: `${c.code} · ${c.title || '未命名'}（第 ${c.depth} 层）`,
      }))
  }, [bootstrap.parentContracts, existingContract, form.contractKind, form.parentContractId])

  useEffect(() => {
    const parentId = form.parentContractId.trim()
    if (!parentId) {
      setHierarchyPreview(null)
      setHierarchyLoading(false)
      return
    }
    const controller = new AbortController()
    setHierarchyLoading(true)
    api
      .getHierarchyPreview(
        existingContract?.id ?? 'new',
        { candidateParentId: parentId, contractKind: form.contractKind },
        controller.signal,
      )
      .then((res) => {
        if (!controller.signal.aborted) setHierarchyPreview(res.preview)
      })
      .catch(() => {
        if (!controller.signal.aborted) setHierarchyPreview(null)
      })
      .finally(() => {
        if (!controller.signal.aborted) setHierarchyLoading(false)
      })
    return () => controller.abort()
  }, [api, existingContract?.id, form.contractKind, form.parentContractId])

  useEffect(() => {
    const parentId = form.parentContractId.trim()
    if (!parentId || form.documentNature !== 'addendum' || form.addendumMode !== 'override') {
      setOverrideImpact(null)
      setOverrideImpactLoading(false)
      return
    }
    const controller = new AbortController()
    setOverrideImpactLoading(true)
    api
      .getOverrideImpact(parentId, controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) setOverrideImpact(res.impact)
      })
      .catch(() => {
        if (!controller.signal.aborted) setOverrideImpact(null)
      })
      .finally(() => {
        if (!controller.signal.aborted) setOverrideImpactLoading(false)
      })
    return () => controller.abort()
  }, [api, form.addendumMode, form.documentNature, form.parentContractId])

  const parentContract = hierarchyPreview?.parentContract ?? null
  const parentTermDiffs = useMemo(
    () => computeParentTermDiffs(form, parentContract),
    [form, parentContract],
  )
  const unresolvedParentConflicts = useMemo(
    () => parentTermDiffs.filter((d) => d.isConflict && d.choice === null),
    [parentTermDiffs],
  )
  const scheduleSummaryText = useMemo(() => formatFormScheduleSummary(form), [form])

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

  const amountDiscrepancy = useMemo(() => {
    const raw = form.explicitTotalAmount.trim()
    if (!raw) return null
    const explicit = Number(raw)
    if (!Number.isFinite(explicit)) return null
    if (linesSummary.total === null) return null
    const diff = Number((explicit - linesSummary.total).toFixed(2))
    if (Math.abs(diff) <= 0.01) return null
    return { explicit, computed: linesSummary.total, diff }
  }, [form.explicitTotalAmount, linesSummary.total])

  const productOccurrenceCounts = useMemo(() => {
    const map = new Map<string, number>()
    for (const line of form.lines) {
      if (!line.productId) continue
      map.set(line.productId, (map.get(line.productId) ?? 0) + 1)
    }
    return map
  }, [form.lines])

  const taxTag =
    linesSummary.taxBasis === 'tax_exclusive'
      ? '未税'
      : linesSummary.taxBasis === 'mixed'
        ? '含税折算'
        : '含税'

  const updateField = <K extends keyof ContractFormState>(key: K, value: ContractFormState[K]) => {
    setForm((current) => ({ ...current, [key]: value }))
  }

  const handleParentContractChange = (nextParentId: string) => {
    setForm((current) => ({
      ...current,
      parentContractId: nextParentId,
      addendumMode: nextParentId ? current.addendumMode : '',
      effectiveBoundaryDate: nextParentId ? current.effectiveBoundaryDate : '',
      parentTermChoices: {},
      selectedRetroactiveExecutionIds: [],
    }))
  }

  const setParentTermChoice = (key: string, choice: 'parent' | 'self') => {
    setForm((current) => ({
      ...current,
      parentTermChoices: { ...current.parentTermChoices, [key]: choice },
    }))
  }

  const toggleRetroactiveExecution = (executionId: string, checked: boolean) => {
    setForm((current) => {
      const next = new Set(current.selectedRetroactiveExecutionIds)
      if (checked) next.add(executionId)
      else next.delete(executionId)
      return { ...current, selectedRetroactiveExecutionIds: [...next] }
    })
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
    setForm((current) => {
      const sameProductTiers = current.lines
        .filter((row, idx) => idx !== index && row.productId === productId)
        .map((row) => row.tierIndex)
      const nextTierIndex = sameProductTiers.length > 0 ? Math.max(...sameProductTiers) + 1 : 0
      const nextLines = current.lines.map((row, idx) =>
        idx === index
          ? {
              ...row,
              productId,
              tierIndex: nextTierIndex,
              ...(prod?.packageUnit ? { quantityUnit: prod.packageUnit } : {}),
              ...(prod?.unitWeightKg != null ? { unitWeightKg: String(prod.unitWeightKg) } : {}),
            }
          : row,
      )
      return { ...current, lines: nextLines }
    })
  }

  const addTierForProduct = (sourceIndex: number) => {
    setForm((current) => {
      const source = current.lines[sourceIndex]
      if (!source || !source.productId || current.lines.length >= 50) return current
      const sameTiers = current.lines.filter((r) => r.productId === source.productId)
      const nextTierIndex = Math.max(...sameTiers.map((r) => r.tierIndex), 0) + 1
      const newLine = createEmptyLine({
        productId: source.productId,
        tierIndex: nextTierIndex,
        tierLabel: `第 ${sameTiers.length + 1} 档`,
        quantityUnit: source.quantityUnit,
        unitWeightKg: source.unitWeightKg,
        pricingMode: source.pricingMode,
        taxRate: source.taxRate,
        taxBasis: source.taxBasis || current.taxBasis,
        tradeTerm: source.tradeTerm || current.tradeTerm,
        priceBasis: source.priceBasis || current.priceBasis,
        paymentDays: source.paymentDays || current.paymentDays,
      })
      const nextLines = [...current.lines]
      if (!source.tierLabel.trim() && sameTiers.length === 1) {
        nextLines[sourceIndex] = { ...source, tierLabel: '第 1 档' }
      }
      nextLines.splice(sourceIndex + 1, 0, newLine)
      return { ...current, lines: nextLines }
    })
  }

  const handleTierRatioChange = (index: number, rawRatio: string) => {
    setForm((current) => {
      const target = current.lines[index]
      if (!target) return current
      const parsedRatio = Number(rawRatio.trim())
      const sameProductLines = current.lines.filter((r) => r.productId && r.productId === target.productId)
      const totalQty = sameProductLines.reduce((acc, row) => {
        const q = Number(row.quantity.trim())
        return Number.isFinite(q) && q > 0 ? acc + q : acc
      }, 0)
      const nextLines = current.lines.map((row, idx) => {
        if (idx !== index) return row
        const nextRow: ContractLineDraft = { ...row, ratioPercent: rawRatio }
        if (Number.isFinite(parsedRatio) && parsedRatio > 0 && parsedRatio <= 100 && totalQty > 0) {
          nextRow.quantity = String(Number(((totalQty * parsedRatio) / 100).toFixed(4)))
        }
        return nextRow
      })
      return { ...current, lines: nextLines }
    })
  }

  const addLine = () => {
    setForm((current) => ({
      ...current,
      lines: [
        ...current.lines,
        createEmptyLine({
          taxBasis: current.taxBasis,
          tradeTerm: current.tradeTerm,
          priceBasis: current.priceBasis,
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
    setParentChangeNotice('')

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
    if (form.parentContractId && hierarchyPreview && !hierarchyPreview.canAttach) {
      setSubmitError(hierarchyPreview.blockReason || '当前父合同挂载关系不符合 3 层嵌套或同方向规则，请重新选择。')
      return
    }
    if (form.documentNature === 'addendum' && form.parentContractId && !form.addendumMode) {
      setSubmitError('补充协议挂载父合同时，请先选择「增量追加」或「修订覆盖」。')
      return
    }
    if (unresolvedParentConflicts.length > 0) {
      setSubmitError(`尚有 ${unresolvedParentConflicts.length} 项父子条款差异待确认，请在下方逐项选择按父合同还是按本单生效。`)
      return
    }
    if (amountDiscrepancy && !form.amountDiscrepancyConfirmed) {
      setSubmitError('约定总额与产品明细合计存在偏差，请点击「按明细回填」或勾选「我已核实上述总额差额无误」后再保存。')
      return
    }

    const payload = buildSavePayload(form, {
      draftId: !isEdit ? draftId : null,
      expectedVersion: existingContract?.version,
      includeStatus: isEdit,
      parentContract,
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
      if (res.parentChangeNotice) {
        setParentChangeNotice(res.parentChangeNotice)
      }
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
      {parentChangeNotice ? (
        <div className="trada-contract-entry__notice" role="status">
          <span>{parentChangeNotice}</span>
          <Button type="button" variant="secondary" onClick={() => setParentChangeNotice('')}>知道了</Button>
        </div>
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

            <div className="trada-contract-entry__hierarchy">
              <SelectField
                label="前序父合同（选填，最多嵌套 3 层）"
                emptyLabel="无（作为顶层主合同）"
                options={parentContractOptions}
                value={form.parentContractId}
                disabled={!canSubmit || saving}
                onChange={handleParentContractChange}
                wrapOptionLabels
              />
              {hierarchyLoading ? (
                <p className="trada-contract-entry__hierarchy-meta">正在读取父合同层级与条款…</p>
              ) : hierarchyPreview ? (
                <div className="trada-contract-entry__hierarchy-meta">
                  <GitBranch size={13} aria-hidden="true" />
                  <span>
                    层级链路：
                    {hierarchyPreview.ancestors.map((a) => `${a.code}（${a.title || '未命名'}）`).join(' → ')}
                    {' → '}
                    <strong>本合同（第 {hierarchyPreview.resultingDepth} / {hierarchyPreview.maxDepth} 层）</strong>
                  </span>
                </div>
              ) : null}
              {hierarchyPreview && !hierarchyPreview.canAttach ? (
                <ErrorState message={hierarchyPreview.blockReason || '当前父合同不允许挂载。'} />
              ) : null}

              {form.documentNature === 'addendum' && form.parentContractId ? (
                <div className="trada-contract-entry__addendum-box">
                  <div className="trada-contract-entry__addendum-head">
                    <span className="trada-contract-entry__sub-label">补充协议生效方式（必选）</span>
                    <SegmentedControl
                      ariaLabel="补充协议生效方式"
                      mode="group"
                      options={ADDENDUM_MODE_OPTIONS}
                      value={form.addendumMode}
                      onChange={(next) => updateField('addendumMode', next as AddendumMode)}
                    />
                  </div>
                  {form.addendumMode === 'override' ? (
                    <div className="trada-contract-entry__override-panel">
                      <div className="trada-contract-entry__override-row">
                        <Field
                          label="新条款/单价生效分界日（选填，默认仅对未提货余量生效）"
                          type="date"
                          value={form.effectiveBoundaryDate}
                          disabled={!canSubmit || saving}
                          onChange={(v) => updateField('effectiveBoundaryDate', v)}
                        />
                      </div>
                      {overrideImpactLoading ? (
                        <p className="trada-contract-entry__hierarchy-meta">正在核算父合同已履约与财务锁账水位…</p>
                      ) : overrideImpact ? (
                        <div className="trada-contract-entry__override-impact">
                          <div className="trada-contract-entry__override-summary">
                            <span>
                              父合同 <strong>{overrideImpact.parentCode}</strong> 履约水位：
                              已财务锁账 <strong>{overrideImpact.lockedBatches.length}</strong> 笔（系统硬拦截，不可回溯）；
                              在途未锁账 <strong>{overrideImpact.inTransitUnlockedBatches.length}</strong> 笔（默认不回溯，按需逐笔勾选）。
                            </span>
                          </div>
                          {overrideImpact.inTransitUnlockedBatches.length > 0 ? (
                            <div className="trada-contract-entry__override-batches">
                              <span className="trada-contract-entry__sub-label">
                                可选回溯的在途未锁账批次（仅勾选的批次会按新单价重算）：
                              </span>
                              {overrideImpact.inTransitUnlockedBatches.map((batch) => {
                                const execId = batch.executionId
                                if (!execId) return null
                                const checked = form.selectedRetroactiveExecutionIds.includes(execId)
                                return (
                                  <div className="trada-contract-entry__override-batch-row" key={batch.fulfillmentLineId}>
                                    <Checkbox
                                      checked={checked}
                                      disabled={!canSubmit || saving}
                                      onCheckedChange={(next) => toggleRetroactiveExecution(execId, next)}
                                    >
                                      <span>
                                        批次 <strong>{batch.batchCode}</strong> · 提货日 {batch.pickupDate || '—'} · 分配量 {batch.allocatedBoxQty}
                                      </span>
                                    </Checkbox>
                                  </div>
                                )
                              })}
                            </div>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>
          </div>
        </fieldset>
      </div>

      {parentContract && parentTermDiffs.length > 0 ? (
        <fieldset className="trada-contract-entry__section">
          <legend>
            父子条款对照与确认（父合同 {parentContract.code}
            {unresolvedParentConflicts.length > 0 ? ` · ${unresolvedParentConflicts.length} 项冲突待选` : ' · 已全部确认'}）
          </legend>
          <p className="trada-contract-entry__diff-hint">
            未填写项默认沿用父合同；本单与父合同不一致的条款必须手动选择生效口径，保存后固化在本合同上，父合同后续修改不会暗改本合同。
          </p>
          <div className="trada-contract-entry__diff-list">
            {parentTermDiffs.map((row) => (
              <div
                className={`trada-contract-entry__diff-row${row.isConflict && row.choice === null ? ' is-unresolved' : ''}`}
                key={row.key}
              >
                <div className="trada-contract-entry__diff-label">
                  <strong>{row.label}</strong>
                  <span>{row.isConflict ? '条款冲突（必选）' : '缺省沿用'}</span>
                </div>
                <div className="trada-contract-entry__diff-values">
                  <span>父合同：<strong>{row.parentDisplay}</strong></span>
                  <span>本单草稿：<strong>{row.selfDisplay}</strong></span>
                </div>
                <div className="trada-contract-entry__diff-switch">
                  <SegmentedControl
                    ariaLabel={`${row.label} 生效条款选择`}
                    mode="group"
                    options={[
                      { value: 'parent', label: '按父合同' },
                      { value: 'self', label: '按本单生效' },
                    ]}
                    value={row.choice ?? ''}
                    onChange={(next) => {
                      if (next === 'parent' || next === 'self') setParentTermChoice(row.key, next)
                    }}
                  />
                </div>
              </div>
            ))}
          </div>
        </fieldset>
      ) : null}

      <fieldset className="trada-contract-entry__section">
        <legend>产品明细</legend>
        <div className="trada-contract-entry__lines">
          {form.lines.map((row, index) => {
            const productOptions = bootstrap.products.map((p) => ({
              value: p.id,
              label: [p.name, p.specification].filter(Boolean).join(' · '),
            }))
            const isMultiTier = Boolean(row.productId && (productOccurrenceCounts.get(row.productId) ?? 0) > 1) || Boolean(row.tierLabel.trim() || row.ratioPercent.trim())
            const subtotal = computeContractLineSubtotal(row)
            return (
              <div className="trada-contract-entry__line-item" key={row.key}>
                <div className={`trada-contract-entry__line-row${form.lines.length > 1 ? ' has-remove' : ''}`}>
                  <SelectField
                    label={`产品 ${index + 1}${isMultiTier ? ` · ${row.tierLabel.trim() || `第 ${row.tierIndex + 1} 档`}` : ''}`}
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
                    <strong>
                      {subtotal !== null
                        ? form.currency
                          ? formatMoneyAmount(subtotal, form.currency)
                          : formatDecimal(subtotal, { scale: 2 })
                        : '—'}
                    </strong>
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

                {(isMultiTier || (canSubmit && row.productId)) ? (
                  <div className="trada-contract-entry__line-tier-bar">
                    {isMultiTier ? (
                      <>
                        <Field
                          label="档位标签"
                          placeholder="如：主单价 / 返利档 / 阶梯价"
                          value={row.tierLabel}
                          disabled={!canSubmit || saving}
                          onChange={(v) => updateLine(index, { tierLabel: v })}
                        />
                        <Field
                          label="占比 (%)"
                          inputMode="decimal"
                          placeholder="可选，按比例联动数量"
                          value={row.ratioPercent}
                          disabled={!canSubmit || saving}
                          onChange={(v) => handleTierRatioChange(index, v)}
                        />
                      </>
                    ) : <span />}
                    {canSubmit && row.productId && form.lines.length < 50 ? (
                      <div className="trada-contract-entry__tier-action">
                        <TextAction
                          icon={<Layers size={14} />}
                          disabled={saving}
                          onClick={() => addTierForProduct(index)}
                        >
                          拆同品价格档位
                        </TextAction>
                      </div>
                    ) : null}
                  </div>
                ) : null}

                {isPerProductTerms ? (
                  <div className="trada-contract-entry__line-terms" aria-label={`产品 ${index + 1} 商业条款`}>
                    <SelectField
                      label="当前报价是否含税"
                      emptyLabel="未约定"
                      options={TAX_OPTIONS}
                      value={row.taxBasis || form.taxBasis}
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
                      emptyLabel="未约定"
                      options={PRICE_OPTIONS}
                      value={row.priceBasis || form.priceBasis}
                      disabled={!canSubmit || saving}
                      onChange={(v) => updateLine(index, { priceBasis: v })}
                      sortOptions={false}
                    />
                    <Field
                      label={paymentTermsLabel(form.contractKind)}
                      inputMode="numeric"
                      placeholder="0 表示现结，留空待补"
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

          <div className="trada-contract-entry__totals-cluster">
            <Field
              label="合同约定总额（选填，留空按明细汇总）"
              inputMode="decimal"
              placeholder={linesSummary.total !== null ? String(linesSummary.total) : '选填'}
              value={form.explicitTotalAmount}
              disabled={!canSubmit || saving}
              onChange={(v) =>
                setForm((current) => ({
                  ...current,
                  explicitTotalAmount: v,
                  amountDiscrepancyConfirmed: false,
                }))
              }
            />
            {linesSummary.pricedLineCount > 0 ? (
              <div className="trada-contract-entry__total-box" role="status" aria-live="polite">
                {linesSummary.total !== null ? (
                  <>
                    <span>明细计算总额（{taxTag}）</span>
                    <strong>
                      {form.currency
                        ? formatMoneyAmount(linesSummary.total, form.currency)
                        : formatDecimal(linesSummary.total, { scale: 2 })}
                    </strong>
                    {linesSummary.taxBasis === 'mixed' && linesSummary.taxExclusiveTotal !== null ? (
                      <small>
                        未税{' '}
                        {form.currency
                          ? formatMoneyAmount(linesSummary.taxExclusiveTotal, form.currency)
                          : formatDecimal(linesSummary.taxExclusiveTotal, { scale: 2 })}
                      </small>
                    ) : null}
                  </>
                ) : (
                  <span>明细计算总额（含税/未税混合，补齐税率后自动折算）</span>
                )}
              </div>
            ) : null}
          </div>
        </div>

        {amountDiscrepancy ? (
          <div className="trada-contract-entry__discrepancy" role="alert">
            <div className="trada-contract-entry__discrepancy-top">
              <span>
                合同约定总额（<strong>{formatMoneyAmount(amountDiscrepancy.explicit, form.currency)}</strong>）与明细合计（
                <strong>{formatMoneyAmount(amountDiscrepancy.computed, form.currency)}</strong>）相差{' '}
                <strong>
                  {amountDiscrepancy.diff > 0 ? '+' : ''}
                  {formatMoneyAmount(amountDiscrepancy.diff, form.currency)}
                </strong>
                。
              </span>
              {canSubmit ? (
                <Button
                  type="button"
                  variant="secondary"
                  disabled={saving}
                  onClick={() =>
                    setForm((current) => ({
                      ...current,
                      explicitTotalAmount: String(amountDiscrepancy.computed),
                      amountDiscrepancyConfirmed: false,
                      amountDiscrepancyNote: '',
                    }))
                  }
                >
                  按明细回填
                </Button>
              ) : null}
            </div>
            <div className="trada-contract-entry__discrepancy-confirm">
              <Checkbox
                checked={form.amountDiscrepancyConfirmed}
                disabled={!canSubmit || saving}
                onCheckedChange={(checked) => updateField('amountDiscrepancyConfirmed', checked)}
              >
                我已核实上述总额差额无误（如抹零、整单折让或含杂费）
              </Checkbox>
              {form.amountDiscrepancyConfirmed ? (
                <Field
                  label="差额说明（选填）"
                  placeholder="例如：合同约定整单抹零 200 元"
                  value={form.amountDiscrepancyNote}
                  disabled={!canSubmit || saving}
                  onChange={(v) => updateField('amountDiscrepancyNote', v)}
                />
              ) : null}
            </div>
          </div>
        ) : null}
      </fieldset>

      <div className="trada-contract-entry__bottom-grid">
        <fieldset className="trada-contract-entry__section">
          <legend>商业条款与结构化对账规则</legend>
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
              emptyLabel="未约定（可沿用父合同）"
              options={(bootstrap.currencies?.length ? bootstrap.currencies : ['CNY', 'USD', 'EUR']).map((c) => ({ value: c, label: c }))}
              value={form.currency}
              disabled={!canSubmit || saving}
              onChange={(v) => updateField('currency', (v as '' | Currency) || '')}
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
                  emptyLabel="未约定"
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
                  emptyLabel="未约定"
                  options={PRICE_OPTIONS}
                  value={form.priceBasis}
                  disabled={!canSubmit || saving}
                  onChange={(v) => updateField('priceBasis', v)}
                  sortOptions={false}
                />
                <Field
                  label={paymentTermsLabel(form.contractKind)}
                  inputMode="numeric"
                  placeholder="0 表示现结，留空待补"
                  value={form.paymentDays}
                  disabled={!canSubmit || saving}
                  onChange={(v) => updateField('paymentDays', v)}
                />
              </>
            )}
          </div>

          <div className="trada-contract-entry__schedule-grid">
            <SelectField
              label="结算对账周期"
              emptyLabel="未约定（待补齐）"
              options={SETTLEMENT_CYCLE_OPTIONS}
              value={form.settlementCycle}
              disabled={!canSubmit || saving}
              onChange={(v) =>
                setForm((current) => ({
                  ...current,
                  settlementCycle: (v as '' | SettlementCycle) || '',
                  reconciliationDay: '',
                  reconciliationDaySecondary: '',
                }))
              }
              sortOptions={false}
            />
            {form.settlementCycle === 'weekly' ? (
              <SelectField
                label="每周对账日"
                emptyLabel="请选择星期"
                options={WEEKDAY_DAY_OPTIONS}
                value={form.reconciliationDay}
                disabled={!canSubmit || saving}
                onChange={(v) => updateField('reconciliationDay', v)}
                sortOptions={false}
              />
            ) : null}
            {form.settlementCycle === 'monthly' || form.settlementCycle === 'semi_monthly' ? (
              <SelectField
                label={form.settlementCycle === 'semi_monthly' ? '上半月对账日' : '每月对账日'}
                emptyLabel="请选择日期"
                options={MONTH_DAY_OPTIONS}
                value={form.reconciliationDay}
                disabled={!canSubmit || saving}
                onChange={(v) => updateField('reconciliationDay', v)}
                sortOptions={false}
              />
            ) : null}
            {form.settlementCycle === 'semi_monthly' ? (
              <SelectField
                label="下半月对账日"
                emptyLabel="请选择日期（31 为月末）"
                options={MONTH_DAY_OPTIONS}
                value={form.reconciliationDaySecondary}
                disabled={!canSubmit || saving}
                onChange={(v) => updateField('reconciliationDaySecondary', v)}
                sortOptions={false}
              />
            ) : null}
            <SelectField
              label="账期起算节点"
              emptyLabel="未约定"
              options={PAYMENT_ANCHOR_OPTIONS}
              value={form.paymentAnchor}
              disabled={!canSubmit || saving}
              onChange={(v) => updateField('paymentAnchor', (v as '' | PaymentAnchor) || '')}
              sortOptions={false}
            />
          </div>
          {scheduleSummaryText ? (
            <p className="trada-contract-entry__schedule-summary">结算对账规则摘要：{scheduleSummaryText}</p>
          ) : null}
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
          {unresolvedParentConflicts.length > 0 ? (
            <span className="trada-contract-entry__footer-warn">
              尚有 {unresolvedParentConflicts.length} 项父子条款差异待确认
            </span>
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

import { useEffect, useMemo, useState } from 'react'
import { Sparkles } from 'lucide-react'
import { Checkbox, CheckboxField } from '@trada/ui/checkbox'
import { Button, SegmentedControl } from '@trada/ui/controls'
import { Field, FileInput, FormGrid, SelectField, TextAreaField } from '@trada/ui/form'
import { Stack } from '@trada/ui/layout'
import { EmptyState } from '@trada/ui/states'
import { Drawer, Modal, ModalActions } from '@trada/ui/surfaces'
import { DataTable, type DataTableColumn } from '@trada/ui/table'
import type { Bootstrap, Currency } from '../../api'
import {
  arApApi,
  INVOICE_KIND_LABELS,
  INVOICE_RETURN_REASON_CODES,
  INVOICE_RETURN_REASON_LABELS,
  type ArApDirection,
  type ArApInvoice,
  type ArApStatement,
  type CreateInvoiceAllocationPayload,
  type InvoiceKind,
  type InvoiceRecognitionResult,
  type InvoiceReturnReasonCode,
  type PactaInvoiceSubmission,
  type SourceLedgerRow,
} from '../../arApApi'
import { notify } from '../../toast'
import { errorMessage, formatBusinessDate } from '../../workspaceModel'
import {
  centsToDecimalString,
  contractDisplay,
  formatMoneyStrict,
  formatSubmissionLinkSummary,
  ownEntityDisplay,
  partyDisplay,
  shanghaiToday,
  SOURCE_TYPE_LABELS,
  sourceKey,
  toCents,
} from './arApHelpers'

type AllocMode = 'statement_line' | 'direct_source' | 'contract_advance'

export interface InvoiceDrawerSeed {
  submission?: PactaInvoiceSubmission | null
  redCreditFromInvoice?: ArApInvoice | null
  initialDirection?: ArApDirection
  initialOwnEntityId?: string
  initialPartyId?: string
  initialCurrency?: Currency
  initialStatementId?: string
  initialSourceKeys?: string[]
}

function confidenceText(field?: { confidence: 'high' | 'medium' | 'low'; value: string | null }): string {
  if (!field || !field.value) return ''
  if (field.confidence === 'high') return 'AI 高置信'
  if (field.confidence === 'medium') return 'AI 中置信'
  return 'AI 低置信（请核对）'
}

export function ArApInvoiceDrawer({
  boot,
  open,
  seed,
  statements,
  sources,
  onClose,
  onSaved,
}: {
  boot: Bootstrap
  open: boolean
  seed: InvoiceDrawerSeed | null
  statements: ArApStatement[]
  sources: SourceLedgerRow[]
  onClose: () => void
  onSaved: () => void
}) {
  const submission = seed?.submission ?? null
  const redOriginal = seed?.redCreditFromInvoice ?? null
  const isRedCredit = Boolean(redOriginal)

  // File & preview state
  const [uploadedFile, setUploadedFile] = useState<File | null>(null)
  const [folioFileId, setFolioFileId] = useState<string | null>(null)
  const [previewUrl, setPreviewUrl] = useState<string | null>(null)
  const [previewMime, setPreviewMime] = useState<string>('')
  const [recognizing, setRecognizing] = useState(false)
  const [recognition, setRecognition] = useState<InvoiceRecognitionResult | null>(null)
  const [recognitionWarning, setRecognitionWarning] = useState('')

  // Form fields
  const [direction, setDirection] = useState<ArApDirection>('receivable')
  const [invoiceKind, setInvoiceKind] = useState<InvoiceKind>('vat_digital_special')
  const [invoiceCode, setInvoiceCode] = useState('')
  const [invoiceNumber, setInvoiceNumber] = useState('')
  const [issueDate, setIssueDate] = useState(() => shanghaiToday())
  const [dueDate, setDueDate] = useState('')
  const [ownEntityId, setOwnEntityId] = useState('')
  const [partyId, setPartyId] = useState('')
  const [currency, setCurrency] = useState<Currency>('CNY')
  const [taxExclusiveAmount, setTaxExclusiveAmount] = useState('')
  const [taxAmount, setTaxAmount] = useState('')
  const [totalAmount, setTotalAmount] = useState('')
  const [notes, setNotes] = useState('')

  // Allocation state
  const [allocMode, setAllocMode] = useState<AllocMode>('statement_line')
  const [selectedStatementIds, setSelectedStatementIds] = useState<Set<string>>(() => new Set())
  const [selectedSourceKeys, setSelectedSourceKeys] = useState<Set<string>>(() => new Set())
  const [advanceContractId, setAdvanceContractId] = useState('')
  const [autoAllocateByWeights, setAutoAllocateByWeights] = useState(true)
  const [manualAmounts, setManualAmounts] = useState<Record<string, string>>({})
  const [transferDirectPayments, setTransferDirectPayments] = useState(true)

  // Submission return modal
  const [returnModalOpen, setReturnModalOpen] = useState(false)
  const [returnReasonCode, setReturnReasonCode] = useState<InvoiceReturnReasonCode>('wrong_invoice_file')
  const [returning, setReturning] = useState(false)

  const [submitError, setSubmitError] = useState('')
  const [submitting, setSubmitting] = useState(false)

  // Reset form when drawer opens / seed changes
  useEffect(() => {
    if (!open) return
    setSubmitError('')
    setRecognition(null)
    setRecognitionWarning('')
    setUploadedFile(null)
    setFolioFileId(submission?.folioFileId ?? null)
    setReturnModalOpen(false)
    setManualAmounts({})

    if (redOriginal) {
      setDirection(redOriginal.direction)
      setInvoiceKind(redOriginal.invoiceKind)
      setInvoiceCode('')
      setInvoiceNumber('')
      setIssueDate(shanghaiToday())
      setDueDate('')
      setOwnEntityId(redOriginal.ownEntityId)
      setPartyId(redOriginal.partyId)
      setCurrency(redOriginal.currency)
      setTaxExclusiveAmount('')
      setTaxAmount('')
      setTotalAmount(redOriginal.totalAmount ? `-${redOriginal.totalAmount.replace(/^-/, '')}` : '')
      setNotes(`冲抵原蓝票 ${redOriginal.invoiceNumber}`)
      setAllocMode('direct_source')
      setSelectedStatementIds(new Set())
      setSelectedSourceKeys(
        new Set(
          redOriginal.allocations
            .filter((a) => a.sourceType && a.sourceId)
            .map((a) => sourceKey(a.sourceType!, a.sourceId!)),
        ),
      )
      setAdvanceContractId('')
      setAutoAllocateByWeights(true)
      setTransferDirectPayments(false)
      return
    }

    if (submission) {
      const dir: ArApDirection = submission.submissionKind === 'sale_invoice' ? 'receivable' : 'payable'
      setDirection(dir)
      setInvoiceKind('vat_digital_special')
      const previewFields = (submission.previewRecognition ?? {}) as Record<string, { value?: string | null }>
      setInvoiceCode(typeof previewFields.invoiceCode?.value === 'string' ? previewFields.invoiceCode.value : '')
      setInvoiceNumber(typeof previewFields.invoiceNumber?.value === 'string' ? previewFields.invoiceNumber.value : '')
      setIssueDate(
        typeof previewFields.issueDate?.value === 'string' && previewFields.issueDate.value
          ? previewFields.issueDate.value
          : shanghaiToday(),
      )
      setDueDate('')
      setOwnEntityId(boot.ownEntities[0]?.id ?? '')
      setPartyId(submission.counterpartyEntityId ?? '')
      setCurrency('CNY')
      setTaxExclusiveAmount('')
      setTaxAmount('')
      setTotalAmount('')
      setNotes(submission.submitterNote || '')
      setAllocMode('direct_source')
      setSelectedStatementIds(new Set())
      // Pre-select matching source keys from Pacta submission links
      const preSelected = new Set<string>()
      for (const link of submission.links) {
        if (link.linkKind === 'fulfillment_line') {
          const matched = sources.find((s) => s.valuation.pactaFulfillmentLineId === link.targetId)
          if (matched) preSelected.add(sourceKey(matched.valuation.sourceType, matched.valuation.sourceId))
        } else if (link.linkKind === 'vehicle_group') {
          const matched = sources.find((s) => s.valuation.pactaVehicleGroupId === link.targetId)
          if (matched) preSelected.add(sourceKey(matched.valuation.sourceType, matched.valuation.sourceId))
        } else if (link.linkKind === 'other_cost_item') {
          const matched = sources.find(
            (s) =>
              (s.valuation.sourceType === 'other_cost_item' || s.valuation.sourceType === 'other_cost_entry') &&
              s.valuation.sourceId === link.targetId,
          )
          if (matched) preSelected.add(sourceKey(matched.valuation.sourceType, matched.valuation.sourceId))
        }
      }
      setSelectedSourceKeys(preSelected)
      setAdvanceContractId('')
      setAutoAllocateByWeights(true)
      setTransferDirectPayments(true)
      return
    }

    setDirection(seed?.initialDirection ?? 'receivable')
    setInvoiceKind('vat_digital_special')
    setInvoiceCode('')
    setInvoiceNumber('')
    setIssueDate(shanghaiToday())
    setDueDate('')
    setOwnEntityId(seed?.initialOwnEntityId || boot.ownEntities[0]?.id || '')
    setPartyId(seed?.initialPartyId || '')
    setCurrency(seed?.initialCurrency || 'CNY')
    setTaxExclusiveAmount('')
    setTaxAmount('')
    setTotalAmount('')
    setNotes('')
    if (seed?.initialStatementId) {
      setAllocMode('statement_line')
      setSelectedStatementIds(new Set([seed.initialStatementId]))
      setSelectedSourceKeys(new Set())
    } else if (seed?.initialSourceKeys?.length) {
      setAllocMode('direct_source')
      setSelectedStatementIds(new Set())
      setSelectedSourceKeys(new Set(seed.initialSourceKeys))
    } else {
      setAllocMode('statement_line')
      setSelectedStatementIds(new Set())
      setSelectedSourceKeys(new Set())
    }
    setAdvanceContractId('')
    setAutoAllocateByWeights(true)
    setTransferDirectPayments(true)
  }, [boot.ownEntities, open, redOriginal, seed, sources, submission])

  // Load file preview URL for Pacta submission
  useEffect(() => {
    if (!open || !submission) {
      setPreviewUrl(null)
      setPreviewMime('')
      return
    }
    const controller = new AbortController()
    let objectUrl: string | null = null
    setPreviewMime(submission.mimeType)
    void arApApi
      .fetchSubmissionFileBlob(submission.id, controller.signal)
      .then((blob) => {
        if (controller.signal.aborted) return
        objectUrl = URL.createObjectURL(blob)
        setPreviewUrl(objectUrl)
      })
      .catch(() => {
        if (!controller.signal.aborted) setPreviewUrl(null)
      })
    return () => {
      controller.abort()
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [open, submission])

  // Clean up local uploaded file preview URL
  useEffect(() => {
    if (!uploadedFile) return
    const url = URL.createObjectURL(uploadedFile)
    setPreviewUrl(url)
    setPreviewMime(uploadedFile.type || (uploadedFile.name.toLowerCase().endsWith('.pdf') ? 'application/pdf' : 'image/jpeg'))
    return () => URL.revokeObjectURL(url)
  }, [uploadedFile])

  const applyRecognition = (rec: InvoiceRecognitionResult) => {
    setRecognition(rec)
    if (rec.fields.invoiceKind.value) setInvoiceKind(rec.fields.invoiceKind.value as InvoiceKind)
    if (rec.fields.invoiceCode.value) setInvoiceCode(rec.fields.invoiceCode.value)
    if (rec.fields.invoiceNumber.value) setInvoiceNumber(rec.fields.invoiceNumber.value)
    if (rec.fields.issueDate.value) setIssueDate(rec.fields.issueDate.value)
    if (rec.fields.currency.value) setCurrency(rec.fields.currency.value as Currency)
    if (rec.fields.taxExclusiveAmount.value) setTaxExclusiveAmount(rec.fields.taxExclusiveAmount.value)
    if (rec.fields.taxAmount.value) setTaxAmount(rec.fields.taxAmount.value)
    if (rec.fields.totalAmount.value) setTotalAmount(rec.fields.totalAmount.value)
    if (rec.entityMatch?.inferredDirection && !isRedCredit) setDirection(rec.entityMatch.inferredDirection)
    if (rec.entityMatch?.matchedOwnEntityId) setOwnEntityId(rec.entityMatch.matchedOwnEntityId)
    if (rec.entityMatch?.matchedPartyId) setPartyId(rec.entityMatch.matchedPartyId)
  }

  const handleUploadAndRecognize = async (file: File | null) => {
    setUploadedFile(file)
    if (!file) {
      setFolioFileId(null)
      setPreviewUrl(null)
      setPreviewMime('')
      return
    }
    setRecognizing(true)
    setRecognitionWarning('')
    setSubmitError('')
    try {
      const res = await arApApi.recognizeInvoiceFile(file)
      setFolioFileId(res.folioFileId)
      if (res.recognition) {
        applyRecognition(res.recognition)
        notify('发票原件已保存并完成 AI 视觉识别', 'success')
      } else {
        setRecognitionWarning(res.warning || '未能自动识别，请对照左侧原件手工填写。')
      }
    } catch (err) {
      setRecognitionWarning(errorMessage(err))
    } finally {
      setRecognizing(false)
    }
  }

  const handleRecognizeSubmission = async () => {
    if (!submission) return
    setRecognizing(true)
    setRecognitionWarning('')
    try {
      const res = await arApApi.recognizeSubmission(submission.id)
      applyRecognition(res.recognition)
      notify('AI 视觉识别已完成，请核对分摊与金额', 'success')
    } catch (err) {
      setRecognitionWarning(errorMessage(err))
    } finally {
      setRecognizing(false)
    }
  }

  // Filter eligible statements / sources / contracts for current direction + ownEntityId + partyId + currency
  const eligibleStatements = useMemo(() => {
    return statements.filter(
      (st) =>
        st.status !== 'voided' &&
        st.direction === direction &&
        (!ownEntityId || st.ownEntityId === ownEntityId) &&
        (!partyId || st.partyId === partyId) &&
        st.currency === currency,
    )
  }, [currency, direction, ownEntityId, partyId, statements])

  const eligibleSources = useMemo(() => {
    return sources.filter(
      (s) =>
        s.valuation.valuationStatus === 'ready' &&
        s.valuation.direction === direction &&
        (!ownEntityId || s.valuation.ownEntityId === ownEntityId) &&
        (!partyId || s.valuation.partyId === partyId) &&
        s.valuation.currency === currency &&
        (isRedCredit
          ? toCents(s.netInvoicedAmount) > 0n
          : toCents(s.unbilledAmount) > 0n),
    )
  }, [currency, direction, isRedCredit, ownEntityId, partyId, sources])

  const eligibleContracts = useMemo(() => {
    const expectedDir = direction === 'receivable' ? 'sale' : 'purchase'
    return boot.legalContracts.filter(
      (c) =>
        c.direction === expectedDir &&
        (!ownEntityId || c.ownEntityId === ownEntityId) &&
        (!partyId || c.partyId === partyId) &&
        c.currency === currency,
    )
  }, [boot.legalContracts, currency, direction, ownEntityId, partyId])

  const handleSubmit = async () => {
    setSubmitError('')
    if (!ownEntityId || !partyId) {
      setSubmitError('请选定我方主体与往来主体。')
      return
    }
    if (!invoiceNumber.trim()) {
      setSubmitError('请填写发票号码。')
      return
    }
    if (!issueDate) {
      setSubmitError('请填写开票日期。')
      return
    }
    if (!totalAmount.trim()) {
      setSubmitError('请填写价税合计金额。')
      return
    }

    const allocations: CreateInvoiceAllocationPayload[] = []
    if (allocMode === 'statement_line') {
      for (const stId of selectedStatementIds) {
        allocations.push({
          allocationMode: 'statement_line',
          statementId: stId,
        })
      }
    } else if (allocMode === 'direct_source') {
      for (const sk of selectedSourceKeys) {
        const src = eligibleSources.find((s) => sourceKey(s.valuation.sourceType, s.valuation.sourceId) === sk)
        if (!src) continue
        allocations.push({
          allocationMode: 'direct_source',
          sourceType: src.valuation.sourceType,
          sourceId: src.valuation.sourceId,
          allocatedAmount: autoAllocateByWeights ? undefined : (manualAmounts[sk]?.trim() || undefined),
        })
      }
    } else if (allocMode === 'contract_advance') {
      if (advanceContractId) {
        allocations.push({
          allocationMode: 'contract_advance',
          legalContractId: advanceContractId,
          allocatedAmount: totalAmount.trim(),
        })
      }
    }

    if (allocations.length === 0) {
      setSubmitError('请至少勾选一个关联对账单、订单源单或预开票合同。')
      return
    }

    setSubmitting(true)
    try {
      await arApApi.createInvoice({
        direction,
        invoiceNature: isRedCredit ? 'red_credit' : 'normal',
        originalInvoiceId: redOriginal?.id ?? null,
        invoiceKind,
        invoiceCode: invoiceCode.trim() || null,
        invoiceNumber: invoiceNumber.trim(),
        issueDate,
        dueDate: dueDate || null,
        ownEntityId,
        partyId,
        currency,
        taxExclusiveAmount: taxExclusiveAmount.trim() || null,
        taxAmount: taxAmount.trim() || null,
        totalAmount: totalAmount.trim(),
        sourceChannel: submission ? 'pacta_submission' : 'richer_direct',
        pactaSubmissionId: submission?.id ?? null,
        folioFileId: submission ? submission.folioFileId : folioFileId,
        recognitionSnapshot: recognition ? (recognition as unknown as Record<string, unknown>) : null,
        notes: notes.trim(),
        autoAllocateByWeights: allocMode === 'statement_line' ? true : autoAllocateByWeights,
        transferExistingDirectPayments: isRedCredit ? false : transferDirectPayments,
        items: recognition?.items ?? [],
        allocations,
      })
      notify(isRedCredit ? '红字冲抵发票已入账' : '发票已确认入账并更新分摊余额', 'success')
      onClose()
      onSaved()
    } catch (err) {
      setSubmitError(errorMessage(err))
    } finally {
      setSubmitting(false)
    }
  }

  const handleReturnSubmission = async () => {
    if (!submission) return
    setReturning(true)
    try {
      await arApApi.returnSubmission(submission.id, returnReasonCode)
      notify(`已退回业务员投递单 ${submission.code}`, 'success')
      setReturnModalOpen(false)
      onClose()
      onSaved()
    } catch (err) {
      notify(errorMessage(err), 'error')
    } finally {
      setReturning(false)
    }
  }

  const drawerTitle = submission
    ? `核验业务员投递发票 · ${submission.code}`
    : redOriginal
      ? `开具红字冲抵发票 · 原票 ${redOriginal.invoiceNumber}`
      : '上传并登记发票'

  const manualAllocSumCents = useMemo(() => {
    let sum = 0n
    for (const sk of selectedSourceKeys) {
      const v = manualAmounts[sk]?.trim()
      if (v && /^-?\d+(?:\.\d{1,2})?$/.test(v)) sum += toCents(v)
    }
    return sum
  }, [manualAmounts, selectedSourceKeys])

  return (
    <>
      <Drawer
        open={open}
        title={drawerTitle}
        className="richer-arap-split-drawer"
        onClose={onClose}
        footer={
          <ModalActions align="end">
            {submission ? (
              <Button variant="danger-subtle" onClick={() => setReturnModalOpen(true)}>
                退回业务员
              </Button>
            ) : null}
            <Button onClick={onClose}>取消</Button>
            <Button variant="primary" disabled={submitting} onClick={() => void handleSubmit()}>
              {submitting ? '正在入账…' : isRedCredit ? '确认红冲入账' : '确认入账'}
            </Button>
          </ModalActions>
        }
      >
        <div className="richer-arap-split">
          {/* Left Pane: Original Invoice File Preview */}
          <div className="richer-arap-split__preview">
            <div className="richer-arap-section-block__head">
              <h3>发票原件预览</h3>
              {submission ? (
                <Button
                  variant="secondary"
                  icon={<Sparkles size={14} />}
                  disabled={recognizing}
                  onClick={() => void handleRecognizeSubmission()}
                >
                  {recognizing ? '识别中…' : 'AI 视觉识别'}
                </Button>
              ) : null}
            </div>

            {!submission && !isRedCredit ? (
              <FileInput
                label="上传发票原件（可选）"
                placeholder="未选择文件（支持对照手工录入）"
                file={uploadedFile}
                accept="application/pdf,image/png,image/jpeg"
                formats={['PDF', 'PNG', 'JPG']}
                description={recognizing ? '正在上传并调用 AI 识别…' : '上传后自动保存至隔离存储并尝试识别票面字段'}
                onFileSelect={(file) => void handleUploadAndRecognize(file)}
              />
            ) : null}

            {submission ? (
              <div className="richer-arap-inline-alert richer-arap-inline-alert--info">
                <strong>业务员投递信息（{submission.submittedByDisplayName || '业务员'}）</strong>
                <span>文件：{submission.fileName}</span>
                <span>预选关联：{formatSubmissionLinkSummary(boot, submission.links)}</span>
                {submission.submitterNote ? <span>备注：{submission.submitterNote}</span> : null}
              </div>
            ) : null}

            {previewUrl ? (
              previewMime === 'application/pdf' ? (
                <iframe
                  title="发票原件 PDF 预览"
                  src={previewUrl}
                  className="richer-arap-split__viewer-frame"
                />
              ) : (
                <img
                  alt={submission?.fileName || uploadedFile?.name || '发票原件预览'}
                  src={previewUrl}
                  className="richer-arap-split__viewer"
                />
              )
            ) : (
              <EmptyState
                title={isRedCredit ? '红字冲抵模式' : '暂无原件预览'}
                message={
                  isRedCredit
                    ? `原蓝字发票：${redOriginal?.invoiceNumber}（有效净额 ${formatMoneyStrict(redOriginal?.effectiveNetAmount, redOriginal?.currency)}）`
                    : '上传 PDF 或图片后将在此处并排展示原件，方便左右核对。'
                }
              />
            )}
          </div>

          {/* Right Pane: AI Fields + Multi-mode Allocation */}
          <div className="richer-arap-split__form">
            {submitError ? <div className="richer-arap-inline-alert" role="alert">{submitError}</div> : null}
            {recognitionWarning ? (
              <div className="richer-arap-inline-alert richer-arap-inline-alert--warning" role="status">
                {recognitionWarning}
              </div>
            ) : null}
            {recognition?.warnings.length ? (
              <div className="richer-arap-inline-alert richer-arap-inline-alert--warning">
                <strong>AI 核对提示</strong>
                {recognition.warnings.map((w) => (
                  <span key={w}>· {w}</span>
                ))}
              </div>
            ) : null}

            <div className="richer-arap-section-block">
              <div className="richer-arap-section-block__head">
                <h3>票面信息</h3>
                {recognition ? (
                  <span className="richer-cell-muted">模型：{recognition.model}</span>
                ) : null}
              </div>

              <FormGrid>
                <SelectField
                  label="发票方向"
                  required
                  disabled={isRedCredit}
                  value={direction}
                  onChange={(val) => setDirection(val as ArApDirection)}
                  options={[
                    { value: 'receivable', label: '销项发票（应收）' },
                    { value: 'payable', label: '进项/运费发票（应付）' },
                  ]}
                  sortOptions={false}
                  showEmptyOption={false}
                />
                <SelectField
                  label="票种"
                  required
                  value={invoiceKind}
                  onChange={(val) => setInvoiceKind(val as InvoiceKind)}
                  description={confidenceText(recognition?.fields.invoiceKind)}
                  options={Object.entries(INVOICE_KIND_LABELS).map(([k, label]) => ({
                    value: k,
                    label,
                  }))}
                  sortOptions={false}
                  showEmptyOption={false}
                />
                <Field
                  label="发票号码"
                  required
                  value={invoiceNumber}
                  onChange={setInvoiceNumber}
                  description={confidenceText(recognition?.fields.invoiceNumber)}
                  placeholder="20 位全电票号或 8 位传统票号"
                />
                <Field
                  label="发票代码（传统票可选）"
                  value={invoiceCode}
                  onChange={setInvoiceCode}
                  description={confidenceText(recognition?.fields.invoiceCode)}
                  placeholder="全电发票留空"
                />
                <Field
                  label="开票日期"
                  type="date"
                  required
                  value={issueDate}
                  onChange={setIssueDate}
                  description={confidenceText(recognition?.fields.issueDate)}
                />
                <Field
                  label="发票到期日（可选）"
                  type="date"
                  value={dueDate}
                  onChange={setDueDate}
                />
                <SelectField
                  label="我方主体"
                  required
                  disabled={isRedCredit}
                  value={ownEntityId}
                  onChange={setOwnEntityId}
                  options={boot.ownEntities.map((oe) => ({ value: oe.id, label: oe.name }))}
                />
                <SelectField
                  label="往来主体"
                  required
                  disabled={isRedCredit}
                  value={partyId}
                  onChange={setPartyId}
                  options={boot.parties.map((p) => ({ value: p.id, label: p.name }))}
                />
                <SelectField
                  label="币种"
                  required
                  disabled={isRedCredit}
                  value={currency}
                  onChange={(val) => setCurrency(val as Currency)}
                  options={boot.currencies.map((c) => ({ value: c, label: c }))}
                  sortOptions={false}
                  showEmptyOption={false}
                />
                <Field
                  label={isRedCredit ? '红字价税合计（负数）' : '价税合计'}
                  required
                  value={totalAmount}
                  onChange={setTotalAmount}
                  description={confidenceText(recognition?.fields.totalAmount)}
                  placeholder={isRedCredit ? '-1000.00' : '0.00'}
                />
                <Field
                  label="不含税金额（可选）"
                  value={taxExclusiveAmount}
                  onChange={setTaxExclusiveAmount}
                  description={confidenceText(recognition?.fields.taxExclusiveAmount)}
                  placeholder="如无保持空白"
                />
                <Field
                  label="税额（可选）"
                  value={taxAmount}
                  onChange={setTaxAmount}
                  description={confidenceText(recognition?.fields.taxAmount)}
                  placeholder="如无保持空白"
                />
              </FormGrid>

              <TextAreaField
                label="备注"
                rows={2}
                value={notes}
                onChange={setNotes}
                placeholder="补充发票说明或与业务员核对结论"
              />
            </div>

            <div className="richer-arap-section-block">
              <div className="richer-arap-section-block__head">
                <h3>分摊台（关联对账单 / 订单 / 预开票合同）</h3>
                {!isRedCredit ? (
                  <SegmentedControl
                    ariaLabel="发票分摊模式"
                    value={allocMode}
                    onChange={(val) => setAllocMode(val as AllocMode)}
                    options={[
                      { value: 'statement_line', label: '按对账单' },
                      { value: 'direct_source', label: '按订单/源单' },
                      { value: 'contract_advance', label: '预开票挂合同' },
                    ]}
                  />
                ) : null}
              </div>

              {allocMode === 'statement_line' ? (
                eligibleStatements.length === 0 ? (
                  <EmptyState
                    title="暂无匹配的对账单"
                    message="当前主体与币种下没有可关联的对账单，可切换至「按订单/源单」或「预开票挂合同」。"
                  />
                ) : (
                  <DataTable
                    ariaLabel="关联对账单选择"
                    tableId="richer.arap.invoice.statements"
                    viewMode="compact"
                    columns={[
                      {
                        key: 'sel',
                        title: '选择',
                        width: 'status',
                        render: (st) => (
                          <Checkbox
                            ariaLabel={`关联对账单 ${st.code}`}
                            checked={selectedStatementIds.has(st.id)}
                            onCheckedChange={(checked) => {
                              setSelectedStatementIds((prev) => {
                                const next = new Set(prev)
                                if (checked) next.add(st.id)
                                else next.delete(st.id)
                                return next
                              })
                            }}
                          />
                        ),
                      },
                      { key: 'code', title: '对账单号', width: 'identity', render: (st) => st.code },
                      {
                        key: 'period',
                        title: '账期',
                        width: 'date',
                        render: (st) => `${formatBusinessDate(st.periodStart)}~${formatBusinessDate(st.periodEnd)}`,
                      },
                      {
                        key: 'gross',
                        title: '确认总额',
                        width: 'amount',
                        numeric: true,
                        render: (st) => formatMoneyStrict(st.confirmedGrossAmount, st.currency),
                      },
                      {
                        key: 'invoiced',
                        title: '已开票',
                        width: 'amount',
                        numeric: true,
                        render: (st) => formatMoneyStrict(st.invoicedAmount, st.currency),
                      },
                    ] satisfies DataTableColumn<ArApStatement>[]}
                    rowKey={(st) => st.id}
                    rows={eligibleStatements}
                    tableClassName="richer-table"
                  />
                )
              ) : null}

              {allocMode === 'direct_source' ? (
                <Stack compact>
                  <div className="richer-arap-summary-bar">
                    <CheckboxField
                      label="按各单未开票余额权重自动分摊（零尾差）"
                      checked={autoAllocateByWeights}
                      onCheckedChange={setAutoAllocateByWeights}
                    />
                    {!autoAllocateByWeights ? (
                      <span>
                        已手填分摊合计：
                        <strong>{formatMoneyStrict(centsToDecimalString(manualAllocSumCents), currency)}</strong>
                      </span>
                    ) : null}
                  </div>
                  {eligibleSources.length === 0 ? (
                    <EmptyState
                      title="暂无可分摊源单"
                      message={`当前主体（${ownEntityDisplay(boot, ownEntityId)} / ${partyDisplay(boot, partyId)}）与币种（${currency}）下没有未开票源单。`}
                    />
                  ) : (
                    <DataTable
                      ariaLabel="关联订单源单选择"
                      tableId="richer.arap.invoice.sources"
                      viewMode="compact"
                      columns={[
                        {
                          key: 'sel',
                          title: '选择',
                          width: 'status',
                          render: (s) => {
                            const sk = sourceKey(s.valuation.sourceType, s.valuation.sourceId)
                            return (
                              <Checkbox
                                ariaLabel={`分摊至 ${s.valuation.reference}`}
                                checked={selectedSourceKeys.has(sk)}
                                onCheckedChange={(checked) => {
                                  setSelectedSourceKeys((prev) => {
                                    const next = new Set(prev)
                                    if (checked) next.add(sk)
                                    else next.delete(sk)
                                    return next
                                  })
                                }}
                              />
                            )
                          },
                        },
                        {
                          key: 'ref',
                          title: '单据编号',
                          width: 'identity',
                          render: (s) => (
                            <div>
                              <strong>{s.valuation.reference}</strong>
                              <div className="richer-cell-muted">
                                {SOURCE_TYPE_LABELS[s.valuation.sourceType]} · {contractDisplay(boot, s.valuation.legalContractId)}
                              </div>
                            </div>
                          ),
                        },
                        {
                          key: 'unbilled',
                          title: isRedCredit ? '已开票净额' : '未开票余额',
                          width: 'amount',
                          numeric: true,
                          render: (s) =>
                            formatMoneyStrict(
                              isRedCredit ? s.netInvoicedAmount : s.unbilledAmount,
                              s.valuation.currency,
                            ),
                        },
                        ...(!autoAllocateByWeights
                          ? [
                              {
                                key: 'manual',
                                title: '本票分摊额',
                                width: 'amount' as const,
                                render: (s: SourceLedgerRow) => {
                                  const sk = sourceKey(s.valuation.sourceType, s.valuation.sourceId)
                                  if (!selectedSourceKeys.has(sk)) return '—'
                                  return (
                                    <Field
                                      label="分摊金额"
                                      labelVisibility="hidden"
                                      value={manualAmounts[sk] ?? ''}
                                      placeholder={isRedCredit ? '-0.00' : s.unbilledAmount ?? '0.00'}
                                      onChange={(val) =>
                                        setManualAmounts((prev) => ({ ...prev, [sk]: val }))
                                      }
                                    />
                                  )
                                },
                              },
                            ]
                          : []),
                      ]}
                      rowKey={(s) => sourceKey(s.valuation.sourceType, s.valuation.sourceId)}
                      rows={eligibleSources}
                      tableClassName="richer-table"
                    />
                  )}
                </Stack>
              ) : null}

              {allocMode === 'contract_advance' ? (
                <SelectField
                  label="预开票关联合同（待后续发运对账后下推重分摊）"
                  required
                  value={advanceContractId}
                  onChange={setAdvanceContractId}
                  options={eligibleContracts.map((c) => ({
                    value: c.id,
                    label: `${c.contractNumber}${c.title ? ` · ${c.title}` : ''}`,
                  }))}
                />
              ) : null}

              {!isRedCredit ? (
                <CheckboxField
                  label="自动将该源单既有的直结核销付款一并结转挂接至本发票（防止重复收付）"
                  checked={transferDirectPayments}
                  onCheckedChange={setTransferDirectPayments}
                />
              ) : null}
            </div>
          </div>
        </div>
      </Drawer>

      {/* Return Pacta Submission Modal (Zero-amount reason codes only!) */}
      <Modal
        open={returnModalOpen}
        title={submission ? `退回业务员 · ${submission.code}` : '退回发票'}
        onClose={() => setReturnModalOpen(false)}
      >
        <Stack>
          <p className="richer-guidance">
            为遵守财务隔离红线，退回给 Pacta 业务员仅发送标准无金额原因码，绝不回传金额或税额信息。
          </p>
          <SelectField
            label="标准退回原因"
            required
            value={returnReasonCode}
            onChange={(val) => setReturnReasonCode(val as InvoiceReturnReasonCode)}
            options={INVOICE_RETURN_REASON_CODES.map((code) => ({
              value: code,
              label: INVOICE_RETURN_REASON_LABELS[code],
            }))}
            sortOptions={false}
            showEmptyOption={false}
          />
          <ModalActions align="end">
            <Button onClick={() => setReturnModalOpen(false)}>取消</Button>
            <Button variant="danger" disabled={returning} onClick={() => void handleReturnSubmission()}>
              {returning ? '正在退回…' : '确认退回业务员'}
            </Button>
          </ModalActions>
        </Stack>
      </Modal>
    </>
  )
}

import { Sparkles } from 'lucide-react'
import { CopyButton } from '@trada/ui/controls'
import { InlineStatus, MicroStatus } from '@trada/ui/states'
import { INVOICE_PREVIEW_KIND_LABELS, type InvoicePreviewState } from '../utils/invoiceSubmission'

export function InvoiceAccessBanners({
  readOnlyPreview,
  hasSubmitPermission,
}: {
  readOnlyPreview: boolean
  hasSubmitPermission: boolean
}) {
  if (readOnlyPreview) {
    return (
      <div className="pacta-receipt-banner" role="status">
        <MicroStatus tone="warning">只读模拟</MicroStatus>
        <span>只读模拟期间仅可查看本人历史投递状态，禁止发票上传、AI 识票、提交、撤回或重提。</span>
      </div>
    )
  }
  if (!hasSubmitPermission) {
    return (
      <div className="pacta-receipt-banner pacta-receipt-banner--danger" role="status">
        <MicroStatus tone="danger">权限受限</MicroStatus>
        <span>当前账号未授予「发票单据：上传与提交核验」权限，请联系管理员在 PassAuth 开通。</span>
      </div>
    )
  }
  return null
}

export function InvoicePreviewIdentityCard({
  recognizing,
  previewResult,
  localDuplicateWarning,
}: {
  recognizing: boolean
  previewResult: InvoicePreviewState | null
  localDuplicateWarning?: string | null
}) {
  const preview = previewResult?.preview ?? null
  const duplicateMsg = previewResult?.duplicateWarning || localDuplicateWarning || null

  return (
    <>
      {recognizing ? (
        <div className="pacta-invoice-preview-status">
          <InlineStatus status="saving" message="正在触发 AI 识票核对（仅提取票号、日期与购销方）…" />
        </div>
      ) : null}

      {duplicateMsg ? (
        <div className="pacta-receipt-banner pacta-receipt-banner--danger" role="alert">
          <MicroStatus tone="danger" blocker>
            {duplicateMsg}
          </MicroStatus>
        </div>
      ) : null}

      {preview ? (
        <div className="pacta-summary-strip pacta-invoice-preview-card" aria-label="1B 无金额识票核对结果">
          <div className="pacta-invoice-preview-card__head">
            <span className="pacta-invoice-preview-card__title">
              <Sparkles size={14} aria-hidden="true" />
              <span>发票身份核对（不含金额）</span>
            </span>
            {preview.invoiceKind.value ? (
              <MicroStatus tone="info">
                {INVOICE_PREVIEW_KIND_LABELS[preview.invoiceKind.value] ?? preview.invoiceKind.value}
              </MicroStatus>
            ) : null}
          </div>
          <div className="pacta-invoice-preview-card__fields">
            <div className="pacta-summary-metric">
              <span>发票号码</span>
              <strong>
                {preview.invoiceNumber.value ? (
                  <span className="pacta-code-inline">
                    <span className="pacta-row-code">{preview.invoiceNumber.value}</span>
                    <CopyButton iconOnly label="复制发票号" value={preview.invoiceNumber.value} />
                  </span>
                ) : (
                  '未识别'
                )}
              </strong>
            </div>
            <div className="pacta-summary-metric">
              <span>开票日期</span>
              <strong>{preview.issueDate.value || '未识别'}</strong>
            </div>
            {preview.invoiceCode.value ? (
              <div className="pacta-summary-metric">
                <span>发票代码</span>
                <strong className="pacta-row-code">{preview.invoiceCode.value}</strong>
              </div>
            ) : null}
            <div className="pacta-summary-metric">
              <span>销售方</span>
              <strong>{preview.sellerName.value || '未识别'}</strong>
              {preview.sellerTaxId.value ? (
                <span className="pacta-row-code">{preview.sellerTaxId.value}</span>
              ) : null}
            </div>
            <div className="pacta-summary-metric">
              <span>购买方</span>
              <strong>{preview.buyerName.value || '未识别'}</strong>
              {preview.buyerTaxId.value ? (
                <span className="pacta-row-code">{preview.buyerTaxId.value}</span>
              ) : null}
            </div>
          </div>
        </div>
      ) : previewResult?.fallbackToManual && previewResult.warning ? (
        <div className="pacta-receipt-banner" role="status">
          <MicroStatus tone="warning">{previewResult.warning}</MicroStatus>
        </div>
      ) : null}
    </>
  )
}

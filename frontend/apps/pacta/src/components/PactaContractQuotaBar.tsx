import { MISSING_VALUE } from '@trada/ui/format'
import type {
  CrossContractSplitPreview,
  PactaContractProductProgress,
  PactaContractSummary,
} from '../types'
import { formatBoxQty, formatTonQty } from '../utils/format'

export function PactaContractQuotaBar({
  contract,
  progress,
  primaryProductId,
  currentBoxes,
  currentTons,
  splitPreview,
  direction,
}: {
  contract: PactaContractSummary | null
  progress: PactaContractProductProgress | null
  primaryProductId: string
  currentBoxes: number
  currentTons: number | null
  splitPreview: CrossContractSplitPreview | null
  direction: 'purchase' | 'sale'
}) {
  const verb = direction === 'purchase' ? '已提' : '已发'
  const directionLabel = direction === 'purchase' ? '采购' : '销售'

  if (!contract) {
    return (
      <div className="pacta-wb-quota-bar pacta-wb-quota-bar--muted" role="status">
        <div className="pacta-wb-quota-bar__content">
          <span className="pacta-wb-quota-bar__left">未选定{directionLabel}合同</span>
          <span className="pacta-wb-quota-bar__right">待选合同 · {MISSING_VALUE}</span>
        </div>
      </div>
    )
  }

  if (!primaryProductId) {
    return (
      <div className="pacta-wb-quota-bar pacta-wb-quota-bar--muted" role="status">
        <div className="pacta-wb-quota-bar__content">
          <span className="pacta-wb-quota-bar__left">选定产品后实时核算合同余量</span>
          <span className="pacta-wb-quota-bar__right">{MISSING_VALUE}</span>
        </div>
      </div>
    )
  }

  if (!progress) {
    return (
      <div className="pacta-wb-quota-bar pacta-wb-quota-bar--muted" role="status">
        <div className="pacta-wb-quota-bar__content">
          <span className="pacta-wb-quota-bar__left">该合同未绑定当前所选产品</span>
          <span className="pacta-wb-quota-bar__right">{MISSING_VALUE}</span>
        </div>
      </div>
    )
  }

  if (progress.isFrameworkUnlimited) {
    return (
      <div className="pacta-wb-quota-bar pacta-wb-quota-bar--muted" role="status">
        <div className="pacta-wb-quota-bar__content">
          <span className="pacta-wb-quota-bar__left">框架不限量</span>
          <span className="pacta-wb-quota-bar__right">按实履约 · {MISSING_VALUE}</span>
        </div>
      </div>
    )
  }

  const useTons =
    progress.agreedQtyTon != null &&
    progress.agreedQtyTon > 0 &&
    progress.remainingAvailableTon != null

  const useBoxes =
    !useTons &&
    progress.agreedQuantity != null &&
    progress.agreedQuantity > 0 &&
    progress.remainingAvailableQty != null

  if (!useTons && !useBoxes) {
    return (
      <div className="pacta-wb-quota-bar pacta-wb-quota-bar--muted" role="status">
        <div className="pacta-wb-quota-bar__content">
          <span className="pacta-wb-quota-bar__left">合同总额度未定</span>
          <span className="pacta-wb-quota-bar__right">{MISSING_VALUE}</span>
        </div>
      </div>
    )
  }

  let usedPct = 0
  let currPct = 0
  let isOver = false
  let usedPart = ''
  let deltaPart = ''
  let rightText = ''
  let overTextForTitle = ''

  const hasOverflowBlocked = Boolean(splitPreview?.overflowPendingBoxQty && splitPreview.overflowPendingBoxQty > 0)
  const hasAutoSplit = Boolean(splitPreview?.needsSplit && !hasOverflowBlocked)

  if (useTons) {
    const total = progress.agreedQtyTon!
    const remainBefore = progress.remainingAvailableTon!
    const used = Math.max(0, total - remainBefore)
    const curr =
      currentTons != null && currentTons > 0
        ? currentTons
        : currentBoxes > 0 && progress.unitWeightKg
          ? (currentBoxes * progress.unitWeightKg) / 1000
          : 0
    const remainAfter = remainBefore - curr
    usedPct = Math.min(100, Math.max(0, (used / total) * 100))
    currPct = Math.min(Math.max(0, 100 - usedPct), Math.max(0, (curr / total) * 100))
    isOver = remainAfter < -0.0005
    const usedNum = formatTonQty(used, { withUnit: false })
    const currNum = formatTonQty(curr, { withUnit: false })
    const totalFmt = formatTonQty(total)
    usedPart = curr > 0 ? `${verb} ${usedNum}` : `${verb} ${formatTonQty(used)}`
    deltaPart = curr > 0 ? `本单 ${currNum}` : ''
    overTextForTitle = formatTonQty(Math.abs(remainAfter))
    rightText =
      isOver && hasAutoSplit
        ? `超 ${formatTonQty(Math.abs(remainAfter), { withUnit: false })} / ${totalFmt} · 顺延拆分`
        : isOver
          ? `超出 ${formatTonQty(Math.abs(remainAfter), { withUnit: false })} / ${totalFmt}`
          : `扣后余 ${formatTonQty(remainAfter, { withUnit: false })} / ${totalFmt}`
  } else {
    const total = progress.agreedQuantity!
    const remainBefore = progress.remainingAvailableQty!
    const unit = progress.agreedUnit || progress.packageUnit || '箱'
    const used = Math.max(0, total - remainBefore)
    const curr = Math.max(0, currentBoxes)
    const remainAfter = remainBefore - curr
    usedPct = Math.min(100, Math.max(0, (used / total) * 100))
    currPct = Math.min(Math.max(0, 100 - usedPct), Math.max(0, (curr / total) * 100))
    isOver = remainAfter < 0
    const usedNum = formatBoxQty(used, '')
    const currNum = formatBoxQty(curr, '')
    const totalFmt = formatBoxQty(total, unit)
    usedPart = curr > 0 ? `${verb} ${usedNum}` : `${verb} ${formatBoxQty(used, unit)}`
    deltaPart = curr > 0 ? `本单 ${currNum}` : ''
    overTextForTitle = formatBoxQty(Math.abs(remainAfter), unit)
    rightText =
      isOver && hasAutoSplit
        ? `超 ${formatBoxQty(Math.abs(remainAfter), '')} / ${totalFmt} · 顺延拆分`
        : isOver
          ? `超出 ${formatBoxQty(Math.abs(remainAfter), '')} / ${totalFmt}`
          : `扣后余 ${formatBoxQty(remainAfter, '')} / ${totalFmt}`
  }

  const isSplitState = isOver && hasAutoSplit
  const isHardOverState = (isOver && !hasAutoSplit) || hasOverflowBlocked

  const barClassName = isSplitState
    ? 'pacta-wb-quota-bar pacta-wb-quota-bar--split'
    : isHardOverState
      ? 'pacta-wb-quota-bar pacta-wb-quota-bar--over'
      : 'pacta-wb-quota-bar'

  const barTitle = isSplitState
    ? `超出单份合同余量，保存时将自动顺延拆分至 ${splitPreview?.allocations.length ?? 2} 份同组有效合同`
    : isHardOverState
      ? `超出可用余量 ${overTextForTitle}，请补充续签合同或调减数量`
      : undefined

  return (
    <div className={barClassName} role="status" title={barTitle}>
      <div className="pacta-wb-quota-bar__fills" aria-hidden="true">
        <div className="pacta-wb-quota-bar__seg-used" style={{ width: `${usedPct}%` }} />
        {currPct > 0 ? (
          <div className="pacta-wb-quota-bar__seg-curr" style={{ width: `${currPct}%` }} />
        ) : null}
      </div>
      <div className="pacta-wb-quota-bar__content">
        <span className="pacta-wb-quota-bar__left">
          {usedPart}
          {deltaPart ? (
            <>
              {' + '}
              <span className="pacta-wb-quota-bar__delta">{deltaPart}</span>
            </>
          ) : null}
        </span>
        <span className="pacta-wb-quota-bar__right">{rightText}</span>
      </div>
    </div>
  )
}

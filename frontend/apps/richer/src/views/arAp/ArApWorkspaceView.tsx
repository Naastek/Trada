import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { FileSpreadsheet, FileUp, Plus, Wallet } from 'lucide-react'
import { isReadOnlyPreviewActive } from '@trada/shared/browserTransport'
import { Button } from '@trada/ui/controls'
import { PageActions, Stack } from '@trada/ui/layout'
import { ErrorState, LoadingState } from '@trada/ui/states'
import { WorkspaceTabsPage, type WorkspaceTab } from '@trada/ui/workspaceTabs'
import type { Bootstrap, TradeDeal } from '../../api'
import {
  arApApi,
  type ArApInvoice,
  type ArApOverviewResult,
  type ArApPayment,
  type ArApStatement,
  type OpeningImportBatch,
  type PactaInvoiceSubmission,
  type SourceLedgerRow,
} from '../../arApApi'
import type { Selection } from '../../workflowTypes'
import type { LineageAnchorTarget } from '../../lineageApi'
import { errorMessage, type BusinessMapTab, type FinanceSubview } from '../../workspaceModel'
import { sourceKey } from './arApHelpers'
import type { InvoiceDrawerSeed } from './ArApInvoiceDrawer'
import { ArApInvoicesTab, type InvoiceSubFilter } from './ArApInvoicesTab'
import { ArApOpeningImportModal } from './ArApOpeningImportModal'
import { ArApOverviewTab } from './ArApOverviewTab'
import type { PaymentDrawerSeed } from './ArApPaymentDrawer'
import { ArApPaymentsTab } from './ArApPaymentsTab'
import { ArApStatementsTab, type StatementCreateSeed } from './ArApStatementsTab'
import { FinanceRemindersView } from '../FinanceRemindersView'

export function ArApWorkspaceView({
  boot,
  subview,
  onSubviewChange,
  onNavigateToBusinessDeal,
  onOpen,
  onReload,
  actions,
  notices,
}: {
  boot: Bootstrap
  subview: FinanceSubview
  onSubviewChange: (next: FinanceSubview) => void
  onNavigateToBusinessDeal?: (deal: TradeDeal, tab: BusinessMapTab) => void
  onOpen?: (selection: Selection) => void
  onReload: () => void
  actions?: ReactNode
  notices?: ReactNode
}) {
  const canManage = boot.capabilities.settle && !isReadOnlyPreviewActive()
  const handleOpenLineage = useCallback(
    (anchor: LineageAnchorTarget) => {
      onOpen?.({ kind: 'lineage', lineageAnchor: anchor })
    },
    [onOpen],
  )

  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [overview, setOverview] = useState<ArApOverviewResult | null>(null)
  const [sources, setSources] = useState<SourceLedgerRow[]>([])
  const [statements, setStatements] = useState<ArApStatement[]>([])
  const [submissions, setSubmissions] = useState<PactaInvoiceSubmission[]>([])
  const [invoices, setInvoices] = useState<ArApInvoice[]>([])
  const [payments, setPayments] = useState<ArApPayment[]>([])
  const [importBatches, setImportBatches] = useState<OpeningImportBatch[]>([])

  // Cross-tab action drawers/modals
  const [statementCreateOpen, setStatementCreateOpen] = useState(false)
  const [statementCreateSeed, setStatementCreateSeed] = useState<StatementCreateSeed | null>(null)

  const [invoiceSubFilter, setInvoiceSubFilter] = useState<InvoiceSubFilter>('all')
  const [invoiceDrawerOpen, setInvoiceDrawerOpen] = useState(false)
  const [invoiceDrawerSeed, setInvoiceDrawerSeed] = useState<InvoiceDrawerSeed | null>(null)

  const [paymentDrawerOpen, setPaymentDrawerOpen] = useState(false)
  const [paymentDrawerSeed, setPaymentDrawerSeed] = useState<PaymentDrawerSeed | null>(null)

  const [openingImportOpen, setOpeningImportOpen] = useState(false)

  const loadArApData = useCallback(async (signal?: AbortSignal) => {
    setLoadError('')
    try {
      const canQuerySubmissions =
        boot.actor.isPlatformAdmin || boot.capabilities.settle || boot.capabilities.globalReporting
      const [
        nextOverview,
        nextSources,
        nextStatements,
        nextInvoices,
        nextPayments,
        nextSubmissions,
        nextBatches,
      ] = await Promise.all([
        arApApi.getOverview({}, signal),
        arApApi.listBillableSources({}, signal),
        arApApi.listStatements({}, signal),
        arApApi.listInvoices({}, signal),
        arApApi.listPayments({ includeOpening: true }, signal),
        canQuerySubmissions
          ? arApApi.listInvoiceSubmissions({}, signal).catch(() => [] as PactaInvoiceSubmission[])
          : Promise.resolve([] as PactaInvoiceSubmission[]),
        canManage
          ? arApApi.listOpeningImportBatches(signal).catch(() => [] as OpeningImportBatch[])
          : Promise.resolve([] as OpeningImportBatch[]),
      ])
      if (signal?.aborted) return
      setOverview(nextOverview)
      setSources(nextSources)
      setStatements(nextStatements)
      setInvoices(nextInvoices)
      setPayments(nextPayments)
      setSubmissions(nextSubmissions)
      setImportBatches(nextBatches)
    } catch (err) {
      if (signal?.aborted) return
      setLoadError(errorMessage(err, '加载应收应付台账失败'))
    } finally {
      if (!signal?.aborted) setLoading(false)
    }
  }, [boot.actor.isPlatformAdmin, boot.capabilities.globalReporting, boot.capabilities.settle, canManage])

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    void loadArApData(controller.signal)
    return () => controller.abort()
  }, [loadArApData])

  const reloadAll = useCallback(() => {
    void loadArApData()
    onReload()
  }, [loadArApData, onReload])

  const pendingSubCount =
    overview?.pendingSubmissionCount ??
    submissions.filter((s) => s.status === 'pending_verification').length

  const tabs: WorkspaceTab<FinanceSubview>[] = [
    { value: 'overview', label: '总览' },
    { value: 'statements', label: `账期对账单 (${statements.length})` },
    {
      value: 'invoices',
      label: pendingSubCount > 0 ? `发票管理 (${pendingSubCount} 待核)` : `发票管理 (${invoices.length})`,
    },
    { value: 'payments', label: `收付款核销 (${payments.length})` },
    { value: 'reminders', label: '到期提醒' },
  ]

  const primaryAction = !canManage ? null : subview === 'statements' ? (
    <Button
      variant="primary"
      icon={<Plus size={15} />}
      onClick={() => {
        setStatementCreateSeed(null)
        setStatementCreateOpen(true)
      }}
    >
      新建对账单
    </Button>
  ) : subview === 'invoices' ? (
    <Button
      variant="primary"
      icon={<FileUp size={15} />}
      onClick={() => {
        setInvoiceDrawerSeed(null)
        setInvoiceDrawerOpen(true)
      }}
    >
      上传/登记发票
    </Button>
  ) : (
    <Button
      variant="primary"
      icon={<Wallet size={15} />}
      onClick={() => {
        setPaymentDrawerSeed({ mode: 'create' })
        setPaymentDrawerOpen(true)
      }}
    >
      登记收付款
    </Button>
  )

  const topBarActions = canManage ? (
    <>
      <PageActions>
        {primaryAction}
        <Button
          variant="secondary"
          icon={<FileSpreadsheet size={15} />}
          onClick={() => setOpeningImportOpen(true)}
        >
          期初 Excel 导入
        </Button>
      </PageActions>
      {actions}
    </>
  ) : (
    actions
  )

  return (
    <>
      <WorkspaceTabsPage
        title="应收应付"
        label="应收应付工作台"
        options={tabs}
        value={subview}
        onChange={onSubviewChange}
        actions={topBarActions}
      >
        <Stack>
          {notices}
          {loadError ? (
            <ErrorState
              title="应收应付台账加载失败"
              message={loadError}
              action={<Button onClick={() => void loadArApData()}>重试</Button>}
            />
          ) : loading && !overview ? (
            <LoadingState variant="page" message="正在加载应收应付账簿…" />
          ) : (
            <>
              {subview === 'overview' ? (
                <ArApOverviewTab
                  boot={boot}
                  overview={overview}
                  sources={sources}
                  statements={statements}
                  invoices={invoices}
                  payments={payments}
                  canManage={canManage}
                  onJumpToSubmissions={() => {
                    setInvoiceSubFilter('queue')
                    onSubviewChange('invoices')
                  }}
                  onStartStatementFromSource={(row) => {
                    if (!row.valuation.ownEntityId || !row.valuation.partyId || !row.valuation.currency) return
                    setStatementCreateSeed({
                      direction: row.valuation.direction,
                      ownEntityId: row.valuation.ownEntityId,
                      partyId: row.valuation.partyId,
                      currency: row.valuation.currency,
                      sourceKeys: [sourceKey(row.valuation.sourceType, row.valuation.sourceId)],
                    })
                    onSubviewChange('statements')
                    setStatementCreateOpen(true)
                  }}
                  onStartInvoiceFromSource={(row) => {
                    setInvoiceDrawerSeed({
                      initialDirection: row.valuation.direction,
                      initialOwnEntityId: row.valuation.ownEntityId ?? undefined,
                      initialPartyId: row.valuation.partyId ?? undefined,
                      initialCurrency: row.valuation.currency ?? undefined,
                      initialSourceKeys: [sourceKey(row.valuation.sourceType, row.valuation.sourceId)],
                    })
                    onSubviewChange('invoices')
                    setInvoiceDrawerOpen(true)
                  }}
                  onStartPaymentFromSource={(row) => {
                    setPaymentDrawerSeed({
                      mode: 'create',
                      initialDirection: row.valuation.direction,
                      initialOwnEntityId: row.valuation.ownEntityId ?? undefined,
                      initialPartyId: row.valuation.partyId ?? undefined,
                      initialCurrency: row.valuation.currency ?? undefined,
                      initialSourceKey: sourceKey(row.valuation.sourceType, row.valuation.sourceId),
                    })
                    onSubviewChange('payments')
                    setPaymentDrawerOpen(true)
                  }}
                  onOpenLineage={onOpen ? handleOpenLineage : undefined}
                />
              ) : null}

              {subview === 'statements' ? (
                <ArApStatementsTab
                  boot={boot}
                  statements={statements}
                  canManage={canManage}
                  createOpen={statementCreateOpen}
                  createSeed={statementCreateSeed}
                  onCloseCreate={() => setStatementCreateOpen(false)}
                  onReload={reloadAll}
                  onOpenLineage={onOpen ? handleOpenLineage : undefined}
                  onGoToInvoiceFromStatement={(st) => {
                    setInvoiceDrawerSeed({
                      initialDirection: st.direction,
                      initialOwnEntityId: st.ownEntityId,
                      initialPartyId: st.partyId,
                      initialCurrency: st.currency,
                      initialStatementId: st.id,
                    })
                    onSubviewChange('invoices')
                    setInvoiceDrawerOpen(true)
                  }}
                />
              ) : null}

              {subview === 'invoices' ? (
                <ArApInvoicesTab
                  boot={boot}
                  invoices={invoices}
                  submissions={submissions}
                  statements={statements}
                  sources={sources}
                  canManage={canManage}
                  subFilter={invoiceSubFilter}
                  onSubFilterChange={setInvoiceSubFilter}
                  drawerOpen={invoiceDrawerOpen}
                  drawerSeed={invoiceDrawerSeed}
                  onOpenDrawer={(seed) => {
                    setInvoiceDrawerSeed(seed)
                    setInvoiceDrawerOpen(true)
                  }}
                  onCloseDrawer={() => setInvoiceDrawerOpen(false)}
                  onReload={reloadAll}
                  onOpenLineage={onOpen ? handleOpenLineage : undefined}
                  onGoToPaymentForInvoice={(inv) => {
                    setPaymentDrawerSeed({
                      mode: 'create',
                      initialInvoiceId: inv.id,
                    })
                    onSubviewChange('payments')
                    setPaymentDrawerOpen(true)
                  }}
                  onOpenOpeningImport={() => setOpeningImportOpen(true)}
                />
              ) : null}

              {subview === 'payments' ? (
                <ArApPaymentsTab
                  boot={boot}
                  payments={payments}
                  invoices={invoices}
                  sources={sources}
                  canManage={canManage}
                  drawerOpen={paymentDrawerOpen}
                  drawerSeed={paymentDrawerSeed}
                  onOpenDrawer={(seed) => {
                    setPaymentDrawerSeed(seed)
                    setPaymentDrawerOpen(true)
                  }}
                  onCloseDrawer={() => setPaymentDrawerOpen(false)}
                  onReload={reloadAll}
                  onOpenLineage={onOpen ? handleOpenLineage : undefined}
                />
              ) : null}

              {subview === 'reminders' ? (
                <FinanceRemindersView
                  boot={boot}
                  onNavigateToBusinessDeal={onNavigateToBusinessDeal}
                  onOpen={onOpen}
                  onReload={reloadAll}
                  onStartStatementFromReminder={(seed) => {
                    setStatementCreateSeed({
                      direction: seed.direction,
                      ownEntityId: seed.ownEntityId,
                      partyId: seed.partyId,
                      currency: seed.currency,
                      sourceKeys: seed.sourceKey ? [seed.sourceKey] : [],
                    })
                    onSubviewChange('statements')
                    setStatementCreateOpen(true)
                  }}
                  onStartPaymentFromReminder={(seed) => {
                    setPaymentDrawerSeed({
                      mode: 'create',
                      initialDirection: seed.direction,
                      initialOwnEntityId: seed.ownEntityId,
                      initialPartyId: seed.partyId,
                      initialCurrency: seed.currency,
                      initialSourceKey: seed.sourceKey,
                    })
                    onSubviewChange('payments')
                    setPaymentDrawerOpen(true)
                  }}
                />
              ) : null}
            </>
          )}
        </Stack>
      </WorkspaceTabsPage>

      <ArApOpeningImportModal
        boot={boot}
        open={openingImportOpen}
        batches={importBatches}
        onClose={() => setOpeningImportOpen(false)}
        onImported={reloadAll}
      />
    </>
  )
}

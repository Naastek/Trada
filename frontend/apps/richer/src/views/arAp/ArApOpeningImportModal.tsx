import { useEffect, useMemo, useState } from 'react'
import { ChoiceSelectControl } from '@trada/ui/choiceSelect'
import { Button, SegmentedControl, TextAction } from '@trada/ui/controls'
import { Field, FileInput, FormGrid, SelectField, TextAreaField } from '@trada/ui/form'
import { RowActions, Stack } from '@trada/ui/layout'
import { EmptyState, StatusBadge } from '@trada/ui/states'
import { Modal, ModalActions, Panel } from '@trada/ui/surfaces'
import { DataTable, TruncatedCell, type DataTableColumn } from '@trada/ui/table'
import type { Bootstrap, Currency } from '../../api'
import {
  arApApi,
  type ArApDirection,
  type OpeningImportBatch,
  type OpeningImportManualMapping,
  type OpeningImportPreviewReport,
  type OpeningPreviewInvoiceGroup,
  type OpeningPreviewRowResult,
} from '../../arApApi'
import { Status } from '../../components/WorkspacePrimitives'
import { notify } from '../../toast'
import { errorMessage, formatBusinessDate } from '../../workspaceModel'
import {
  contractDisplay,
  directionLabel,
  formatMoneyStrict,
  ownEntityDisplay,
  shanghaiToday,
} from './arApHelpers'

type WizardTab = 'upload' | 'batches'

export function ArApOpeningImportModal({
  boot,
  open,
  batches,
  onClose,
  onImported,
}: {
  boot: Bootstrap
  open: boolean
  batches: OpeningImportBatch[]
  onClose: () => void
  onImported: () => void
}) {
  const [wizardTab, setWizardTab] = useState<WizardTab>('upload')

  // Stage 1: explicit context & Excel file (no silent currency guessing!)
  const [direction, setDirection] = useState<ArApDirection>('receivable')
  const [ownEntityId, setOwnEntityId] = useState('')
  const [currency, setCurrency] = useState<Currency | ''>('')
  const [cutoffDate, setCutoffDate] = useState(() => shanghaiToday())
  const [file, setFile] = useState<File | null>(null)

  // Stage 2: dry-run preview & 3B manual disambiguation mappings
  const [preview, setPreview] = useState<OpeningImportPreviewReport | null>(null)
  const [manualMappings, setManualMappings] = useState<Record<string, { executionId: string; partyId: string }>>({})
  const [previewing, setPreviewing] = useState(false)
  const [committing, setCommitting] = useState(false)
  const [wizardError, setWizardError] = useState('')

  // Revert batch modal
  const [revertTarget, setRevertTarget] = useState<OpeningImportBatch | null>(null)
  const [revertReason, setRevertReason] = useState('')
  const [revertError, setRevertError] = useState('')
  const [reverting, setReverting] = useState(false)

  useEffect(() => {
    if (!open) return
    setWizardError('')
    setPreview(null)
    setManualMappings({})
    setFile(null)
    setRevertTarget(null)
    if (boot.ownEntities.length === 1) {
      setOwnEntityId((cur) => cur || boot.ownEntities[0]!.id)
    }
  }, [boot.ownEntities, open])

  // Candidate historical executions matching selected ownEntity + currency
  const executionOptions = useMemo(() => {
    return boot.executions
      .filter((e) => {
        const contractId = direction === 'receivable' ? e.saleContractId : e.purchaseContractId
        if (!contractId) return false
        const lc = boot.legalContracts.find((c) => c.id === contractId)
        if (!lc) return false
        if (ownEntityId && lc.ownEntityId !== ownEntityId) return false
        if (currency && lc.currency !== currency) return false
        return true
      })
      .map((e) => {
        const contractId = direction === 'receivable' ? e.saleContractId : e.purchaseContractId
        const contractNo = contractDisplay(boot, contractId)
        return {
          value: e.id,
          label: `${e.reference || e.pactaBatchCode || e.id.slice(0, 8)} · ${contractNo} · ${formatBusinessDate(e.executionDate)}`,
        }
      })
  }, [boot, currency, direction, ownEntityId])

  const buildManualMappingList = (): OpeningImportManualMapping[] => {
    return Object.entries(manualMappings)
      .filter(([, m]) => Boolean(m.executionId))
      .map(([erpDocNo, m]) => ({
        erpDocNo,
        executionId: m.executionId,
        ...(m.partyId ? { partyId: m.partyId } : {}),
      }))
  }

  const runPreview = async () => {
    setWizardError('')
    if (!ownEntityId) {
      setWizardError('请先选定我方主体。')
      return
    }
    if (!currency) {
      setWizardError('请明确选择期初建账币种（禁止系统默认猜测）。')
      return
    }
    if (!cutoffDate) {
      setWizardError('请填写期初截止基准日。')
      return
    }
    if (!file) {
      setWizardError('请先选择外部 ERP 导出的 Excel（.xlsx）文件。')
      return
    }

    setPreviewing(true)
    try {
      const report = await arApApi.previewOpeningImport({
        file,
        direction,
        ownEntityId,
        currency,
        cutoffDate,
        manualMappings: buildManualMappingList(),
      })
      setPreview(report)
      if (!report.canCommit) {
        notify(`预检完成：发现 ${report.blockingErrorCount} 项阻断错误，请逐行处理后再建账`, 'error')
      } else {
        notify('预检全部通过，可确认原子建账', 'success')
      }
    } catch (err) {
      setWizardError(errorMessage(err))
    } finally {
      setPreviewing(false)
    }
  }

  const handleCommit = async () => {
    if (!file || !currency || !preview?.canCommit) return
    setWizardError('')
    setCommitting(true)
    try {
      const res = await arApApi.commitOpeningImport({
        file,
        direction,
        ownEntityId,
        currency,
        cutoffDate,
        manualMappings: buildManualMappingList(),
      })
      notify(`期初导入批次 ${res.batchCode} 已完成原子建账`, 'success')
      setPreview(null)
      setFile(null)
      onImported()
      setWizardTab('batches')
    } catch (err) {
      setWizardError(errorMessage(err))
    } finally {
      setCommitting(false)
    }
  }

  const handleRevertBatch = async () => {
    if (!revertTarget) return
    setRevertError('')
    if (!revertReason.trim()) {
      setRevertError('撤销期初导入批次必须填写原因。')
      return
    }
    setReverting(true)
    try {
      const res = await arApApi.revertOpeningImportBatch(revertTarget.id, revertReason.trim())
      notify(`已撤销期初批次 ${res.batchCode} 并释放单据身份`, 'success')
      setRevertTarget(null)
      onImported()
    } catch (err) {
      setRevertError(errorMessage(err))
    } finally {
      setReverting(false)
    }
  }

  return (
    <>
      <Modal
        open={open}
        title="外部 ERP 历史期初 Excel 导入向导"
        className="richer-arap-import-modal"
        mobilePresentation="sheet"
        onClose={onClose}
        footer={
          wizardTab === 'upload' ? (
            <ModalActions align="end">
              <Button onClick={onClose}>关闭</Button>
              <Button variant="secondary" disabled={previewing} onClick={() => void runPreview()}>
                {previewing ? '预检解析中…' : preview ? '重新预检' : '上传并预检'}
              </Button>
              <Button
                variant="primary"
                disabled={committing || !preview?.canCommit}
                onClick={() => void handleCommit()}
              >
                {committing ? '正在建账…' : '确认原子建账'}
              </Button>
            </ModalActions>
          ) : (
            <ModalActions align="end">
              <Button onClick={onClose}>关闭</Button>
            </ModalActions>
          )
        }
      >
        <Stack>
          <div className="richer-arap-section-block__head">
            <SegmentedControl
              ariaLabel="期初导入向导视图"
              value={wizardTab}
              onChange={(val) => setWizardTab(val as WizardTab)}
              options={[
                { value: 'upload', label: '两阶段预检导入' },
                { value: 'batches', label: `已导入批次历史 (${batches.length})` },
              ]}
            />
            <span className="richer-cell-muted">
              3B 口径：强制匹配系统已有历史合同与订单，未匹配行直接报错阻断；空白未知项保持「待核」绝不补零
            </span>
          </div>

          {wizardTab === 'upload' ? (
            <Stack>
              {wizardError ? <div className="richer-arap-inline-alert" role="alert">{wizardError}</div> : null}

              <FormGrid>
                <SelectField
                  label="账务方向"
                  required
                  value={direction}
                  onChange={(val) => {
                    setDirection(val as ArApDirection)
                    setPreview(null)
                  }}
                  options={[
                    { value: 'receivable', label: '销售应收期初表' },
                    { value: 'payable', label: '采购应付期初表' },
                  ]}
                  sortOptions={false}
                  showEmptyOption={false}
                />
                <SelectField
                  label="我方主体"
                  required
                  value={ownEntityId}
                  onChange={(val) => {
                    setOwnEntityId(val)
                    setPreview(null)
                  }}
                  options={boot.ownEntities.map((oe) => ({ value: oe.id, label: oe.name }))}
                />
                <SelectField
                  label="结算币种（必选）"
                  required
                  value={currency}
                  onChange={(val) => {
                    setCurrency(val as Currency)
                    setPreview(null)
                  }}
                  options={boot.currencies.map((c) => ({ value: c, label: c }))}
                  sortOptions={false}
                />
                <Field
                  label="期初截止基准日"
                  type="date"
                  required
                  value={cutoffDate}
                  onChange={(val) => {
                    setCutoffDate(val)
                    setPreview(null)
                  }}
                />
              </FormGrid>

              <FileInput
                label="选择外部 ERP 对账 Excel（.xlsx）"
                placeholder="未选择文件（例如：合同管理 财务需求.xlsx）"
                file={file}
                accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                formats={['XLSX']}
                description="须包含「单据编号」「开票金额」「未核销收款/付款」等标准表头；支持多行共票自动聚合"
                onFileSelect={(next) => {
                  setFile(next)
                  setPreview(null)
                  setManualMappings({})
                }}
              />

              {preview ? (
                <Stack>
                  {preview.globalErrors.length > 0 ? (
                    <div className="richer-arap-inline-alert" role="alert">
                      <strong>全局阻断校验</strong>
                      {preview.globalErrors.map((err) => (
                        <span key={err}>· {err}</span>
                      ))}
                    </div>
                  ) : null}

                  <div className="richer-arap-summary-bar">
                    <span>总行数：<strong>{preview.totalRows}</strong></span>
                    <span>已匹配历史合同/订单：<strong>{preview.matchedRows}</strong></span>
                    <span>未匹配：<strong>{preview.unmatchedRows}</strong></span>
                    <span>阻断错误：<strong>{preview.blockingErrorCount}</strong></span>
                    <span>复核警告：<strong>{preview.warningCount}</strong></span>
                    <span>同票号聚合发票：<strong>{preview.invoiceGroups.length} 张</strong></span>
                    <Status tone={preview.canCommit ? 'positive' : 'critical'}>
                      {preview.canCommit ? '预检通过，可原子建账' : '存在阻断项，禁止提交'}
                    </Status>
                  </div>

                  <Panel title={`逐行匹配与横向勾稽预检（${preview.rows.length} 行）`}>
                    <DataTable
                      ariaLabel="期初导入逐行预检结果"
                      tableId="richer.arap.opening_preview_rows"
                      viewMode="compact"
                      columns={[
                        {
                          key: 'rowNo',
                          title: '行号',
                          width: 'status',
                          numeric: true,
                          render: (r) => `R${r.excelRowNumber}`,
                        },
                        {
                          key: 'docNo',
                          title: 'ERP 单据编号 / 发票号',
                          width: 'identity',
                          minWidth: '12rem',
                          render: (r) => (
                            <div>
                              <strong>{r.erpDocNo || '—'}</strong>
                              <div className="richer-cell-muted">
                                {r.invoiceNumber ? `票号 ${r.invoiceNumber}` : '未填发票号'}
                              </div>
                            </div>
                          ),
                        },
                        {
                          key: 'party',
                          title: '往来主体',
                          width: 'content',
                          render: (r) => (
                            <div>
                              <TruncatedCell>{r.partyName || '—'}</TruncatedCell>
                              {!r.matchedPartyId ? (
                                <Status tone="critical">未匹配主体</Status>
                              ) : null}
                            </div>
                          ),
                        },
                        {
                          key: 'amounts',
                          title: '已核销 / 未核销 / 开票 / 未开票',
                          width: 'wide-content',
                          minWidth: '17rem',
                          numeric: true,
                          render: (r) => (
                            <span>
                              {r.settledPaidRaw ?? '—'} / {r.unsettledRaw ?? '—'} / {r.invoicedRaw ?? '—'} / {r.uninvoicedRaw ?? '—'}
                            </span>
                          ),
                        },
                        {
                          key: 'match',
                          title: '历史合同/订单匹配',
                          width: 'wide-content',
                          minWidth: '15rem',
                          render: (r) => {
                            if (r.matchedSourceId && r.errors.length === 0) {
                              return (
                                <Status tone="positive">
                                  已匹配 {contractDisplay(boot, r.matchedContractId)}
                                </Status>
                              )
                            }
                            const mapping = manualMappings[r.erpDocNo] ?? { executionId: '', partyId: '' }
                            return (
                              <Stack compact>
                                {r.errors.map((e) => (
                                  <StatusBadge key={e} tone="danger" blocker>
                                    {e}
                                  </StatusBadge>
                                ))}
                                {r.warnings.map((w) => (
                                  <Status key={w} tone="warning">
                                    {w}
                                  </Status>
                                ))}
                                {r.erpDocNo && executionOptions.length > 0 ? (
                                  <ChoiceSelectControl
                                    label="手工绑定历史订单"
                                    allLabel="指定历史订单（3B）"
                                    options={executionOptions}
                                    selectedValues={mapping.executionId ? [mapping.executionId] : []}
                                    onSelectedValuesChange={(values) =>
                                      setManualMappings((prev) => ({
                                        ...prev,
                                        [r.erpDocNo]: {
                                          executionId: values[0] ?? '',
                                          partyId: prev[r.erpDocNo]?.partyId ?? '',
                                        },
                                      }))
                                    }
                                  />
                                ) : null}
                              </Stack>
                            )
                          },
                        },
                      ] satisfies DataTableColumn<OpeningPreviewRowResult>[]}
                      rowKey={(r) => `${r.excelRowNumber}:${r.identityKey}`}
                      rows={preview.rows}
                      tableClassName="richer-table"
                    />
                  </Panel>

                  {preview.invoiceGroups.length > 0 ? (
                    <Panel title={`同票号聚合建账预览（${preview.invoiceGroups.length} 张）`}>
                      <DataTable
                        ariaLabel="同票号聚合发票预览"
                        tableId="richer.arap.opening_preview_invoices"
                        viewMode="compact"
                        columns={[
                          { key: 'invNo', title: '发票号码', width: 'wide-content', render: (g) => g.invoiceNumber },
                          { key: 'party', title: '往来主体', width: 'content', render: (g) => g.partyName || '—' },
                          { key: 'cnt', title: '合并单数', width: 'status', numeric: true, render: (g) => `${g.rowCount} 行` },
                          {
                            key: 'allocSum',
                            title: '导入分摊合计',
                            width: 'amount',
                            numeric: true,
                            render: (g) => formatMoneyStrict(g.importedAllocatedSum, preview.currency),
                          },
                          {
                            key: 'pending',
                            title: '防臆造标记',
                            width: 'wide-content',
                            render: (g) => (
                              <div>
                                <Status tone="warning">开票日：待核 · 整票总额：待核</Status>
                                {g.errors.map((e) => (
                                  <div key={e} className="richer-cell-muted">{e}</div>
                                ))}
                              </div>
                            ),
                          },
                        ] satisfies DataTableColumn<OpeningPreviewInvoiceGroup>[]}
                        rowKey={(g) => g.invoiceNumber}
                        rows={preview.invoiceGroups}
                        tableClassName="richer-table"
                      />
                    </Panel>
                  ) : null}
                </Stack>
              ) : null}
            </Stack>
          ) : batches.length === 0 ? (
            <EmptyState
              title="暂无历史期初导入批次"
              message="完成期初 Excel 导入后，可在此查看导入摘要并在未发生后续人工核销时整批撤销。"
            />
          ) : (
            <DataTable
              ariaLabel="期初导入批次历史"
              tableId="richer.arap.opening_batches"
              viewMode="compact"
              columns={[
                { key: 'code', title: '批次号', width: 'identity', render: (b) => b.code },
                { key: 'dir', title: '方向', width: 'status', render: (b) => directionLabel(b.direction) },
                { key: 'own', title: '我方主体', width: 'content', render: (b) => ownEntityDisplay(boot, b.ownEntityId) },
                { key: 'cur', title: '币种 / 截止日', width: 'date', render: (b) => `${b.currency} · ${formatBusinessDate(b.cutoffDate)}` },
                { key: 'file', title: '文件名', width: 'wide-content', render: (b) => <TruncatedCell>{b.fileName}</TruncatedCell> },
                {
                  key: 'summary',
                  title: '建账摘要',
                  width: 'content',
                  render: (b) =>
                    `${b.summary.totalRows ?? 0} 行 · ${b.summary.createdInvoiceCount ?? 0} 票 · ${b.summary.createdOpeningPaymentCount ?? 0} 结转`,
                },
                {
                  key: 'status',
                  title: '状态',
                  width: 'status',
                  render: (b) => (
                    <Status tone={b.status === 'committed' ? 'positive' : 'neutral'}>
                      {b.status === 'committed' ? '已建账' : `已撤销${b.revertReason ? `（${b.revertReason}）` : ''}`}
                    </Status>
                  ),
                },
                {
                  key: 'actions',
                  title: '操作',
                  width: 'actions',
                  resizable: false,
                  render: (b) =>
                    b.status === 'committed' ? (
                      <RowActions>
                        <TextAction
                          onClick={() => {
                            setRevertReason('')
                            setRevertError('')
                            setRevertTarget(b)
                          }}
                        >
                          撤销整批
                        </TextAction>
                      </RowActions>
                    ) : (
                      '—'
                    ),
                },
              ]}
              rowKey={(b) => b.id}
              rows={batches}
              tableClassName="richer-table"
            />
          )}
        </Stack>
      </Modal>

      <Modal
        open={Boolean(revertTarget)}
        title={revertTarget ? `撤销期初导入批次 · ${revertTarget.code}` : '撤销批次'}
        onClose={() => setRevertTarget(null)}
      >
        <Stack>
          {revertError ? <div className="richer-arap-inline-alert" role="alert">{revertError}</div> : null}
          <p className="richer-guidance">
            撤销将原子作废本批次创建的期初发票、期初已核销结转记录，并释放单据身份以支持修正 Excel 后重导。若本批次发票已发生后续人工收付款或红冲，系统会拦截撤销。
          </p>
          <TextAreaField
            label="撤销原因"
            required
            rows={3}
            value={revertReason}
            onChange={setRevertReason}
            placeholder="例如：我方主体选错，需撤销重导"
          />
          <ModalActions align="end">
            <Button onClick={() => setRevertTarget(null)}>取消</Button>
            <Button variant="danger" disabled={reverting} onClick={() => void handleRevertBatch()}>
              {reverting ? '正在撤销…' : '确认撤销整批'}
            </Button>
          </ModalActions>
        </Stack>
      </Modal>
    </>
  )
}

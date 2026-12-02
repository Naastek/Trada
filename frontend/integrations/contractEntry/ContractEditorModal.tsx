import { useCallback, useEffect, useId, useMemo, useState, type ReactNode } from 'react'
import { Tab, TabList, TabPanel, Tabs } from 'react-aria-components'
import { Save } from 'lucide-react'
import { isReadOnlyPreviewActive } from '@trada/shared/browserTransport'
import { Button } from '@trada/ui/controls'
import { ErrorState, LoadingState } from '@trada/ui/states'
import { Modal, ModalActions } from '@trada/ui/surfaces'
import {
  createContractEditorApi,
  readCachedContractEditorBootstrap,
  readCachedContractEditorContract,
  writeCachedContractEditorBootstrap,
  writeCachedContractEditorContract,
  type ContractEditorBootstrap,
  type ContractEditorContract,
} from './api'
import { ContractEntryForm } from './ContractEntryForm'

export interface ContractEditorExtraTab {
  id: string
  label: string
  render: (contract: ContractEditorContract) => ReactNode
}

export interface ContractEditorModalProps {
  open: boolean
  apiBasePath: string
  sessionExpiredEventName?: string
  /** Pass contractId to edit an existing Folio contract; omit to create a new contract. */
  contractId?: string | null
  readOnly?: boolean
  extraTabs?: ContractEditorExtraTab[]
  extraActions?: (contract: ContractEditorContract) => ReactNode
  onClose: () => void
  onSaved?: (contract: ContractEditorContract) => void
  onOpenDuplicateContract?: (duplicate: { id: string; code: string; title: string }) => void
}

export function ContractEditorModal({
  open,
  apiBasePath,
  sessionExpiredEventName,
  contractId = null,
  readOnly = false,
  extraTabs = [],
  extraActions,
  onClose,
  onSaved,
  onOpenDuplicateContract,
}: ContractEditorModalProps) {
  const api = useMemo(
    () => createContractEditorApi(apiBasePath, sessionExpiredEventName),
    [apiBasePath, sessionExpiredEventName],
  )
  const formId = useId()
  const readOnlyPreview = isReadOnlyPreviewActive()
  const effectiveReadOnly = readOnlyPreview || Boolean(readOnly)

  const [bootstrap, setBootstrap] = useState<ContractEditorBootstrap | null>(null)
  const [contract, setContract] = useState<ContractEditorContract | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [activeTab, setActiveTab] = useState('details')

  const load = useCallback(async () => {
    if (!open) return
    const cachedBoot = readCachedContractEditorBootstrap(apiBasePath)
    const cachedContract = contractId ? readCachedContractEditorContract(apiBasePath, contractId) : null
    if (cachedBoot && (!contractId || cachedContract)) {
      setBootstrap(cachedBoot)
      setContract(cachedContract)
      setLoading(false)
    } else {
      setLoading(true)
    }
    setError('')
    setActiveTab('details')
    try {
      const [bootData, contractData] = await Promise.all([
        api.bootstrap(),
        contractId ? api.getContract(contractId) : Promise.resolve(null),
      ])
      writeCachedContractEditorBootstrap(apiBasePath, bootData)
      setBootstrap(bootData)
      if (contractId && contractData?.contract) {
        writeCachedContractEditorContract(apiBasePath, contractId, contractData.contract)
      }
      setContract(contractData?.contract ?? null)
    } catch (cause) {
      if (!cachedBoot || (contractId && !cachedContract)) {
        setError(cause instanceof Error ? cause.message : '加载合同信息失败')
      }
    } finally {
      setLoading(false)
    }
  }, [api, apiBasePath, open, contractId])

  useEffect(() => {
    if (open) void load()
    else {
      setContract(null)
      setError('')
    }
  }, [open, load])

  if (!open) return null

  const isEdit = Boolean(contractId)
  const canEdit =
    !effectiveReadOnly &&
    Boolean(bootstrap && (isEdit ? bootstrap.permissions.canEdit : bootstrap.permissions.canCreate))
  const modalTitle = isEdit
    ? `${canEdit ? '编辑' : '查看'}合同${contract ? ` · ${contract.code}` : ''}`
    : '新建合同'

  const showTabs = Boolean(contract && extraTabs.length > 0)

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={modalTitle}
      mobilePresentation="sheet"
      className="trada-contract-editor-modal"
    >
      {loading && !bootstrap ? (
        <LoadingState message="正在加载合同信息…" />
      ) : error || !bootstrap || (isEdit && !contract) ? (
        <ErrorState
          message={error || '未找到该合同'}
          action={<Button onClick={() => void load()}>重试</Button>}
        />
      ) : showTabs && contract ? (
        <Tabs selectedKey={activeTab} onSelectionChange={(key) => setActiveTab(String(key))} keyboardActivation="manual">
          <TabList className="folio-detail-tabs" aria-label="合同详情">
            <Tab id="details">合同详情</Tab>
            {extraTabs.map((tab) => (
              <Tab key={tab.id} id={tab.id}>
                {tab.label}
              </Tab>
            ))}
          </TabList>
          <TabPanel id="details" shouldForceMount>
            <ContractEntryForm
              key={`${contract.id}:${contract.version}`}
              api={api}
              bootstrap={bootstrap}
              existingContract={contract}
              readOnly={effectiveReadOnly}
              formId={formId}
              hideFooter
              onSavingChange={setSaving}
              onOpenDuplicateContract={onOpenDuplicateContract}
              onSaved={(saved) => {
                onSaved?.(saved)
                onClose()
              }}
            />
          </TabPanel>
          {extraTabs.map((tab) => (
            <TabPanel key={tab.id} id={tab.id}>
              {activeTab === tab.id ? tab.render(contract) : null}
            </TabPanel>
          ))}
        </Tabs>
      ) : (
        <ContractEntryForm
          key={contract ? `${contract.id}:${contract.version}` : 'new-contract'}
          api={api}
          bootstrap={bootstrap}
          existingContract={contract}
          readOnly={effectiveReadOnly}
          formId={formId}
          hideFooter
          onSavingChange={setSaving}
          onOpenDuplicateContract={onOpenDuplicateContract}
          onSaved={(saved) => {
            onSaved?.(saved)
            onClose()
          }}
        />
      )}

      <ModalActions align="end">
        {contract && extraActions ? extraActions(contract) : null}
        {activeTab === 'details' && canEdit && bootstrap && (!isEdit || contract) ? (
          <>
            <Button
              type="submit"
              form={formId}
              variant="primary"
              icon={<Save size={15} />}
              loading={saving}
              loadingLabel="正在保存…"
            >
              {isEdit ? '保存合同修改' : '保存合同'}
            </Button>
            <Button disabled={saving} onClick={onClose}>
              取消
            </Button>
          </>
        ) : (
          <Button disabled={saving} onClick={onClose}>
            关闭
          </Button>
        )}
      </ModalActions>
    </Modal>
  )
}

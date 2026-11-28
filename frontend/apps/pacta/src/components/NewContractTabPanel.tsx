import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { isReadOnlyPreviewActive } from '@trada/shared/browserTransport'
import { TRADA_API_BASE_PATHS } from '@trada/shared/runtimeTopology'
import { Button } from '@trada/ui/controls'
import { EmptyState, ErrorState, LoadingState } from '@trada/ui/states'
import { Page } from '@trada/ui/surfaces'
import {
  ContractEntryForm,
  createContractEditorApi,
  createEmptyContractForm,
  type ContractEditorBootstrap,
  type ContractEditorContract,
  type ContractFormState,
  type ContractKind,
} from '../../../../integrations/contractEntry'
import { SESSION_EXPIRED_EVENT, toast } from '../api'

export interface NewContractTabPanelProps {
  initialKind?: ContractKind
  onOpenContractTab: (contractId: string) => void
  onDirtyChange?: (dirty: boolean) => void
  onContractCreated: (contract: ContractEditorContract) => void
}

export function NewContractTabPanel({
  initialKind = 'purchase',
  onOpenContractTab,
  onDirtyChange,
  onContractCreated,
}: NewContractTabPanelProps) {
  const editorApi = useMemo(
    () => createContractEditorApi(TRADA_API_BASE_PATHS.pacta, SESSION_EXPIRED_EVENT),
    [],
  )
  const readOnlyPreview = isReadOnlyPreviewActive()

  const [bootstrap, setBootstrap] = useState<ContractEditorBootstrap | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')

  const [initialForm] = useState<ContractFormState>(() => createEmptyContractForm(initialKind))
  const [form, setForm] = useState<ContractFormState>(initialForm)
  const [baselineSnapshot, setBaselineSnapshot] = useState<string>(() => JSON.stringify(initialForm))
  const [sessionKey, setSessionKey] = useState(0)

  const onDirtyChangeRef = useRef(onDirtyChange)
  useEffect(() => {
    onDirtyChangeRef.current = onDirtyChange
  }, [onDirtyChange])

  const loadBootstrap = useCallback(async () => {
    setLoading(true)
    setLoadError('')
    try {
      const data = await editorApi.bootstrap()
      setBootstrap(data)
    } catch (cause) {
      setLoadError(cause instanceof Error ? cause.message : '加载合同录入环境失败')
    } finally {
      setLoading(false)
    }
  }, [editorApi])

  useEffect(() => {
    void loadBootstrap()
  }, [loadBootstrap])

  const canCreate = !readOnlyPreview && Boolean(bootstrap?.permissions.canCreate)

  const isDirty = useMemo(() => {
    if (!canCreate) return false
    return JSON.stringify(form) !== baselineSnapshot
  }, [canCreate, form, baselineSnapshot])

  const prevDirtyRef = useRef<boolean | null>(null)
  useEffect(() => {
    if (prevDirtyRef.current !== isDirty) {
      prevDirtyRef.current = isDirty
      onDirtyChangeRef.current?.(isDirty)
    }
  }, [isDirty])

  useEffect(() => () => {
    onDirtyChangeRef.current?.(false)
  }, [])

  const resetForm = useCallback(() => {
    const next = createEmptyContractForm(initialKind)
    setForm(next)
    setBaselineSnapshot(JSON.stringify(next))
    setSessionKey((k) => k + 1)
  }, [initialKind])

  return (
    <Page title="新录入合同">
      {loading && !bootstrap ? (
        <LoadingState message="正在加载合同录入表单…" />
      ) : loadError || !bootstrap ? (
        <ErrorState
          message={loadError || '合同录入表单暂不可用'}
          action={<Button onClick={() => void loadBootstrap()}>重试</Button>}
        />
      ) : readOnlyPreview ? (
        <EmptyState
          title="只读模拟模式不支持合同录入"
          message="退出只读模拟后可直接录入合同。"
        />
      ) : !bootstrap.permissions.canCreate ? (
        <EmptyState
          title="当前账号暂无合同录入权限"
          message="如需录入合同，请联系系统管理员开通合同新建权限。"
        />
      ) : (
        <ContractEntryForm
          key={`new-contract-${sessionKey}`}
          api={editorApi}
          bootstrap={bootstrap}
          formState={form}
          onFormStateChange={setForm}
          onReset={resetForm}
          onOpenDuplicateContract={(dup) => onOpenContractTab(dup.id)}
          onSaved={(saved) => {
            toast(`已保存合同 ${saved.code}（${saved.title}）`)
            onContractCreated(saved)
          }}
        />
      )}
    </Page>
  )
}

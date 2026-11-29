import { errorMessage } from './errorMessage'
import { useRef, useState, type ReactNode } from 'react'
import { DeleteContext } from './deleteContext'
import { notify } from './toast'
import { Button, TextAction } from '@trada/ui/controls'
import { Modal, ModalActions, useConfirmDialog } from '@trada/ui/surfaces'
import { ErrorState, LoadingState, SuccessState } from '@trada/ui/states'
import { Stack } from '@trada/ui/layout'
import { richerApi, type Bootstrap } from './api'
import { deletionPlan, deleteLabels, type DeleteReference, type DeleteTarget } from './deletionPlan'

const folioMasterDataKinds = new Set<DeleteTarget['kind']>(['entities', 'customerGroups', 'parties', 'products'])
const deleteRecord = (target: DeleteTarget) => ({ contractLinks: richerApi.deleteContractLink, customerTitles: richerApi.deleteCustomerTitle, categories: richerApi.deleteCategory, portfolios: richerApi.deleteBusinessPortfolio, deals: richerApi.deleteDeal, contracts: richerApi.deleteLegalContract })[target.kind as 'contractLinks' | 'customerTitles' | 'categories' | 'portfolios' | 'deals' | 'contracts'](target.id)
const messageOf = (error: unknown) => errorMessage(error, '操作失败，请重试。')

export function DeleteResolutionProvider({ boot, children, onRefresh, onInspect, onBeforeOpen }: { boot: Bootstrap; children: ReactNode; onRefresh: () => Promise<Bootstrap | undefined>; onInspect: (reference: DeleteReference) => void; onBeforeOpen: () => void }) {
  const [path, setPath] = useState<DeleteTarget[]>([])
  const [busy, setBusy] = useState(false)
  const busyRef = useRef(false)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')
  const [fresh, setFresh] = useState(false)
  const [completed, setCompleted] = useState(false)
  const { confirm, confirmDialog } = useConfirmDialog()
  const target = path.at(-1)
  const unlink = target?.kind === 'contractLinks'
  const verb = unlink ? '解除' : '删除'
  const plan = target ? deletionPlan(boot, target) : null
  const refresh = async () => {
    if (busyRef.current) return
    busyRef.current = true; setBusy(true); setFresh(false); setError('')
    try {
      if (!await onRefresh()) throw new Error('关联清单刷新失败，请重试后再删除。')
      setFresh(true)
    } catch (cause) { setError(messageOf(cause)) }
    finally { busyRef.current = false; setBusy(false) }
  }
  const open = (next: DeleteTarget) => {
    if (busyRef.current) return
    if (folioMasterDataKinds.has(next.kind)) {
      onInspect({ key: `${next.kind}:${next.id}`, label: deleteLabels[next.kind], name: next.name, target: next })
      return
    }
    onBeforeOpen(); setPath([next]); setCompleted(false); setSuccess(''); void refresh()
  }
  const remove = async () => {
    if (completed || !target || !plan || !fresh || busyRef.current || plan.references.length || plan.reasons.length) return
    busyRef.current = true; setBusy(true)
    try {
      const confirmed = await confirm({ title: `确认${verb}${deleteLabels[target.kind]}`, message: `确定${unlink ? '解除' : '永久删除'}“${target.name}”吗？`, impact: [target.kind === 'contractLinks' ? '只解除当前采销合同的关系，合同本身和历史资料会保留。' : target.kind === 'contracts' ? '合同、修订、执行依据和合同附件会一并删除，空的背靠背关系会解除。' : '只删除当前这一条记录，关联项需分别处理。', unlink ? '解除前会重新校验订单与成本引用；如需重新配对，请另行建立关系。' : '删除后不可恢复；系统将在删除时重新校验引用与权限。'], confirmLabel: unlink ? '确认解除' : '确认永久删除', confirmMode: 'hold', confirmVariant: 'danger' })
      if (!confirmed) return
      setError(''); setSuccess(''); setFresh(false)
      await deleteRecord(target)
      setSuccess(`“${target.name}”已${verb}。`); notify(`“${target.name}”已${verb}。`, "success")
      if (path.length === 1) setCompleted(true)
      else setPath(current => current.slice(0, -1))
      if (!await onRefresh()) throw new Error('删除已成功，但关联清单刷新失败。请刷新后继续。')
      setFresh(true)
    } catch (cause) {
      setError(`${messageOf(cause)}。可查看关联项，或打开当前资料选择停用 / 归档；未列出的历史引用需由管理员核查。`)
      // A conflict may be a newly-created or owner-invisible reference. Never
      // infer that an empty client list authorizes a cascade or local removal.
    } finally { busyRef.current = false; setBusy(false) }
  }
  return <DeleteContext.Provider value={open}>{children}
    <Modal mobilePresentation="sheet" open={Boolean(target)} title="删除前处理" onClose={() => { if (!busyRef.current) { setPath([]); setError(''); setSuccess('') } }}>
      {target && plan ? <Stack>
        <nav aria-label="删除处理路径">{path.map((item, index) => <span key={`${item.kind}:${item.id}`}><TextAction disabled={busy} onClick={() => { setPath(path.slice(0, index + 1)); setError(''); setSuccess('') }}>{item.name}</TextAction>{index < path.length - 1 ? ' / ' : ''}</span>)}</nav>
        {completed ? <SuccessState message={`“${target.name}”已${verb}。关闭后可继续维护其他资料。`} /> : <p>准备{verb}{deleteLabels[target.kind]}“{target.name}”。请先逐项处理关联记录，再返回删除当前记录。</p>}
        <p>订单、对账、法律历史与原始凭证需要保留。归档或停用可停止后续使用，但不会解除历史引用。</p>
        {busy ? <LoadingState message="正在核对关联记录" /> : null}
        {success && !completed ? <SuccessState message={success} /> : null}
        {error ? <ErrorState message={error} action={<Button disabled={busy} onClick={() => void refresh()}>重新核对关联</Button>} /> : null}
        {!completed && plan.reasons.map(reason => <p key={reason}>{reason}</p>)}
        {!completed && (plan.references.length ? <ul>{plan.references.map(reference => <li key={reference.key}><strong>{reference.label}：{reference.name}</strong> <TextAction disabled={busy} onClick={() => {
          if (reference.target) { setPath([...path, reference.target]); setError(''); setSuccess('') }
          else { if (!reference.documentId) setPath([]); onInspect(reference) }
        }}>{reference.target ? '处理关联' : reference.documentId ? '查看文件' : '查看记录'}</TextAction></li>)}</ul> : <p>当前可见范围内未发现下级关联；删除前将再次校验关联记录。</p>)}
        <ModalActions>
          <Button disabled={busy} onClick={() => { setPath([]); setError(''); }}>关闭</Button>
          <Button disabled={busy} onClick={() => void refresh()}>刷新关联清单</Button>
          <Button disabled={busy || completed || target.kind === "customerTitles"} onClick={() => { setPath([]); onInspect({ key: `${target.kind}:${target.id}`, name: target.name, label: deleteLabels[target.kind], target }) }}>查看 / 编辑当前记录</Button>
          <Button disabled={busy || completed || !fresh || Boolean(plan.references.length || plan.reasons.length)} variant="danger" onClick={() => void remove()}>{verb}当前{deleteLabels[target.kind]}</Button>
        </ModalActions>
      </Stack> : null}
    </Modal>
    {confirmDialog}
  </DeleteContext.Provider>
}

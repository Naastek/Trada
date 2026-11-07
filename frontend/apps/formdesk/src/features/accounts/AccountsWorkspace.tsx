import { PersonalPreferences } from '../../components/PersonalPreferences'
import { useEffect, useState } from 'react'
import { Button } from '@trada/ui/controls'
import { EmptyState } from '@trada/ui/states'
import { FileInput } from '@trada/ui/form'
import { Page } from '@trada/ui/surfaces'
import type { ToastTone } from '@trada/ui/toast'

import { requestErrorMessage, requestJson } from '../../api/client'
import { readOptimizedSigningImage } from '../../signingImage'
import type { BootstrapPayload, CustomerRecord, UserRecord } from '../../../shared/types'
import { useMasterDataPreferences } from '../../components/masterDataPreferences'

function formatCustomerName(customer: CustomerRecord | undefined): string {
  if (!customer) return ''
  return customer.shortName && customer.shortName !== customer.name
    ? `${customer.shortName}（${customer.name}）`
    : customer.name
}

function userRoleLabel(user: UserRecord): string {
  return user.role === 'admin' || user.modulePermissions?.locked ? '管理员' : '普通用户'
}

export function AccountsWorkspace({
  bootstrap,
  onBootstrapChange,
  onToast,
}: {
  bootstrap: BootstrapPayload
  onBootstrapChange: (bootstrap: BootstrapPayload) => void
  onToast: (text: string, tone?: ToastTone) => void
}) {
  const { readOnly } = useMasterDataPreferences()
  const account = readOnly ? bootstrap.currentUser : bootstrap.authenticatedUser ?? bootstrap.currentUser
  const [signatureImage, setSignatureImage] = useState(account.signatureImage ?? '')
  const [signatureFile, setSignatureFile] = useState<File | null>(null)
  const [isSaving, setIsSaving] = useState(false)

  useEffect(() => {
    setSignatureImage(account.signatureImage ?? '')
    setSignatureFile(null)
  }, [account.id, account.signatureImage])

  async function readAccountSignatureFile(file: File | null) {
    if (!file || readOnly) return

    setSignatureFile(file)
    try {
      setSignatureImage(await readOptimizedSigningImage(file, 'signature'))
    } catch (error) {
      onToast(requestErrorMessage(error, '签名图片读取失败。'), 'error')
    }
  }

  function renderCustomerPermissions(): string {
    const customerIds = account.customerIds ?? []
    if (customerIds.length === 0) return '无客户权限'

    const customerNames = customerIds
      .map((customerId) => bootstrap.masterData.customers.find((customer) => customer.id === customerId))
      .filter(Boolean)
      .map((customer) => formatCustomerName(customer))

    return customerNames.length > 0 ? customerNames.join('、') : '无客户权限'
  }

  async function saveSignature() {
    if (readOnly) return
    setIsSaving(true)
    try {
      const payload = await requestJson<BootstrapPayload>('/api/account/signature', {
        method: 'PUT',
        body: JSON.stringify({ signatureImage }),
      })
      onBootstrapChange(payload)
      onToast('签名已更新。', 'success')
    } catch (error) {
      onToast(requestErrorMessage(error, '签名保存失败。'), 'error')
    } finally {
      setIsSaving(false)
    }
  }

  return (
    <Page title="账号">
      <PersonalPreferences key={bootstrap.currentUser.id} bootstrap={bootstrap} onBootstrapChange={onBootstrapChange} />
      <div className="settings-layout settings-layout--single accounts-layout accounts-layout--single">
        <section className="panel account-profile-panel" aria-labelledby="account-profile-title">
          <div className="panel-heading"><h2 id="account-profile-title">当前账号</h2></div>
          <dl className="account-profile-list">
            <div><dt>用户名</dt><dd>{account.username}</dd></div>
            <div><dt>姓名</dt><dd>{account.name || '/'}</dd></div>
            <div><dt>角色</dt><dd>{userRoleLabel(account)}</dd></div>
            <div><dt>客户权限</dt><dd>{renderCustomerPermissions()}</dd></div>
          </dl>
        </section>
        <section className="panel account-signature-panel" aria-labelledby="account-signature-title">
          <div className="panel-heading"><h2 id="account-signature-title">我的签名</h2></div>
          <FileInput disabled={readOnly} accept="image/*" file={signatureFile} label="签名图片" placeholder="未选择图片" instruction="选择、拖拽或粘贴图片" onFileSelect={(file) => void readAccountSignatureFile(file)} onReject={(message) => onToast(message, 'error')} />
          {signatureImage ? <div className="account-signature-preview"><img alt="当前账号签名" src={signatureImage} /><Button disabled={readOnly} variant="danger" onClick={() => setSignatureImage('')}>移除签名</Button></div> : <EmptyState className="muted account-signature-empty" title={null} message="未配置签名图片。" />}
          <div className="form-actions"><Button variant="primary" disabled={isSaving || readOnly} onClick={() => void saveSignature()} loading={isSaving}>保存签名</Button></div>
        </section>
      </div>
    </Page>
  )
}

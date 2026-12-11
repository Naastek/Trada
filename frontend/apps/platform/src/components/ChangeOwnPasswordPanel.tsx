import { useState, type FormEvent } from 'react'
import { Button } from '@trada/ui/controls'
import { CheckboxField, Field } from '@trada/ui/form'
import { Panel } from '@trada/ui/surfaces'
import { evaluatePassword } from '@trada/shared/passwordPolicy'

import { requestErrorMessage, changeOwnPassword, type ChangeOwnPasswordResponse } from '../api'
import { ToastMessage } from './Toast'
import type { ToastNotice } from './toastEvents'
import { PasswordStrength } from './PasswordStrength'

interface ChangeOwnPasswordPanelProps {
  title?: string
  description?: string
  username?: string
  showTrustDeviceOption?: boolean
  defaultTrustDevice?: boolean
  onPasswordChanged?: (result: ChangeOwnPasswordResponse) => void
}

export function ChangeOwnPasswordPanel({
  title = '修改密码',
  description,
  username,
  showTrustDeviceOption = false,
  defaultTrustDevice = false,
  onPasswordChanged,
}: ChangeOwnPasswordPanelProps) {
  const [currentPassword, setCurrentPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [trustDevice, setTrustDevice] = useState(defaultTrustDevice)
  const [message, setMessage] = useState<ToastNotice | null>(null)
  const [isSaving, setIsSaving] = useState(false)
  const canSubmit = currentPassword.length > 0 && evaluatePassword(newPassword).accepted && !isSaving

  async function submitPasswordChange(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setMessage(null)
    setIsSaving(true)

    try {
      const result = await changeOwnPassword(
        currentPassword,
        newPassword,
        showTrustDeviceOption ? trustDevice : undefined,
      )
      setCurrentPassword('')
      setNewPassword('')
      setMessage({
        message: result.account ? '密码修改成功，其他设备已下线' : '密码修改成功，请重新登录',
        tone: 'success',
      })
      onPasswordChanged?.(result)
    } catch (error) {
      setMessage({ message: requestErrorMessage(error, '密码修改失败'), tone: 'error' })
    } finally {
      setIsSaving(false)
    }
  }

  return (
    <Panel className="password-panel" title={title}>
      {description ? <p className="summary-copy">{description}</p> : null}
      <form className="inline-form-grid" onSubmit={(event) => void submitPasswordChange(event)}>
        {username ? (
          <input autoComplete="username" hidden name="username" readOnly type="text" value={username} />
        ) : null}
        <Field
          label="当前密码"
          autoComplete="current-password"
          id="own-current-password"
          name="currentPassword"
          revealable
          type="password"
          value={currentPassword}
          onChange={setCurrentPassword}
        />
        <Field
          label="新密码"
          autoComplete="new-password"
          id="own-new-password"
          name="newPassword"
          revealable
          type="password"
          value={newPassword}
          onChange={setNewPassword}
        />
        <PasswordStrength password={newPassword} />
        {showTrustDeviceOption ? (
          <CheckboxField
            checked={trustDevice}
            description="仅在自己的浏览器或已安装的 Trada 中勾选。连续 30 天未使用后需重新登录。"
            disabled={isSaving}
            label="信任此设备（30 天免登录）"
            onCheckedChange={setTrustDevice}
          />
        ) : null}
        <Button disabled={!canSubmit} type="submit">
          修改密码
        </Button>
      </form>
      <ToastMessage notice={message} />
    </Panel>
  )
}

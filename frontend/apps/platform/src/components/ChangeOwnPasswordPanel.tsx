import { useState, type FormEvent } from 'react'
import { Button } from '@trada/ui/controls'
import { Field } from '@trada/ui/form'
import { Panel } from '@trada/ui/surfaces'
import { evaluatePassword } from '@trada/shared/passwordPolicy'

import { requestErrorMessage, changeOwnPassword } from '../api'
import { ToastMessage } from './Toast'
import type { ToastNotice } from './toastEvents'
import { PasswordStrength } from './PasswordStrength'

interface ChangeOwnPasswordPanelProps {
  title?: string
  description?: string
  username?: string
  onPasswordChanged?: () => void
}

export function ChangeOwnPasswordPanel({
  title = '修改密码',
  description,
  username,
  onPasswordChanged,
}: ChangeOwnPasswordPanelProps) {
  const [currentPassword, setCurrentPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [message, setMessage] = useState<ToastNotice | null>(null)
  const [isSaving, setIsSaving] = useState(false)
  const canSubmit = currentPassword.length > 0 && evaluatePassword(newPassword).accepted && !isSaving

  async function submitPasswordChange(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setMessage(null)
    setIsSaving(true)

    try {
      await changeOwnPassword(currentPassword, newPassword)
      setCurrentPassword('')
      setNewPassword('')
      setMessage({ message: '密码修改成功，请重新登录', tone: 'success' })
      onPasswordChanged?.()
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
        <Button disabled={!canSubmit} type="submit">
          修改密码
        </Button>
      </form>
      <ToastMessage notice={message} />
    </Panel>
  )
}

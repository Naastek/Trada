import { useState, type FormEvent } from 'react'
import { Button } from '@trada/ui/controls'
import { Field } from '@trada/ui/form'
import { evaluatePassword } from '@trada/shared/passwordPolicy'

import { requestErrorMessage, changeOwnPassword } from '../api'
import { ToastMessage } from './Toast'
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
  const [message, setMessage] = useState('')
  const [isSaving, setIsSaving] = useState(false)
  const canSubmit = currentPassword.length > 0 && evaluatePassword(newPassword).accepted && !isSaving

  async function submitPasswordChange(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setMessage('')
    setIsSaving(true)

    try {
      await changeOwnPassword(currentPassword, newPassword)
      setCurrentPassword('')
      setNewPassword('')
      setMessage('密码修改成功，请重新登录')
      onPasswordChanged?.()
    } catch (error) {
      setMessage(requestErrorMessage(error, '密码修改失败'))
    } finally {
      setIsSaving(false)
    }
  }

  return (
    <section className="panel password-panel" aria-labelledby="own-password-title">
      <div className="panel-heading">
        <div className="panel-title-row">
          <h2 id="own-password-title">{title}</h2>
        </div>
      </div>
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
      <ToastMessage value={message} />
    </section>
  )
}

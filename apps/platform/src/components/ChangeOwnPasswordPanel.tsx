import { useState, type FormEvent } from 'react'

import { changeOwnPassword } from '../api'

export function ChangeOwnPasswordPanel() {
  const [currentPassword, setCurrentPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [message, setMessage] = useState('')
  const [isSaving, setIsSaving] = useState(false)
  const canSubmit = currentPassword.length > 0 && newPassword.trim().length >= 8 && !isSaving

  async function submitPasswordChange(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setMessage('')
    setIsSaving(true)

    try {
      await changeOwnPassword(currentPassword, newPassword.trim())
      setCurrentPassword('')
      setNewPassword('')
      setMessage('Password changed')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Password change failed')
    } finally {
      setIsSaving(false)
    }
  }

  return (
    <section className="message-panel password-panel" aria-labelledby="own-password-title">
      <h2 id="own-password-title">Change password</h2>
      <form className="inline-form-grid" onSubmit={(event) => void submitPasswordChange(event)}>
        <label>
          Current password
          <input
            autoComplete="current-password"
            type="password"
            value={currentPassword}
            onChange={(event) => setCurrentPassword(event.target.value)}
          />
        </label>
        <label>
          New password
          <input
            autoComplete="new-password"
            type="password"
            value={newPassword}
            onChange={(event) => setNewPassword(event.target.value)}
          />
        </label>
        <button className="secondary-button" disabled={!canSubmit} type="submit">
          Change password
        </button>
      </form>
      {message ? <p className="sync-message">{message}</p> : null}
    </section>
  )
}

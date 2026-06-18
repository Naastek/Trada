import { FormEvent, useState } from 'react'
import { LogIn } from 'lucide-react'
import { Button } from '@trada/ui/controls'

import { getCurrentAccount, login, type CurrentAccount } from '../api'
import { safeNextPath } from './loginNextPath'

interface LoginProps {
  onAuthenticated: (account: CurrentAccount) => void
}

export function Login({ onAuthenticated }: LoginProps) {
  const [error, setError] = useState('')
  const [isSubmitting, setIsSubmitting] = useState(false)
  const errorMessageClassName = error
    ? 'error-message login-error-message'
    : 'error-message login-error-message login-error-message--empty'

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const formData = new FormData(event.currentTarget)
    const submittedUsername = String(formData.get('username') ?? '').trim()
    const submittedPassword = String(formData.get('password') ?? '')

    if (!submittedUsername || !submittedPassword) {
      setError('请输入用户名和密码')
      return
    }

    setError('')
    setIsSubmitting(true)

    try {
      await login(submittedUsername, submittedPassword)
      const response = await getCurrentAccount()

      if (!response.account) {
        throw new Error('登录会话未创建')
      }

      const nextPath = safeNextPath(new URLSearchParams(window.location.search).get('next'))

      if (response.account.mustChangePassword) {
        onAuthenticated(response.account)
        return
      }

      if (nextPath) {
        window.location.assign(nextPath)
        return
      }

      onAuthenticated(response.account)
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : '登录失败')
    } finally {
      setIsSubmitting(false)
    }
  }

  return (
    <main className="login-shell">
      <form className="login-panel" onSubmit={(event) => void submit(event)}>
        <p className="eyebrow">Trada 平台</p>
        <h1>PassAuth 登录</h1>
        <label>
          用户名
          <input autoComplete="username" name="username" />
        </label>
        <label>
          密码
          <input
            autoComplete="current-password"
            name="password"
            type="password"
          />
        </label>
        <p
          aria-live="polite"
          className={errorMessageClassName}
        >
          {error}
        </p>
        <Button disabled={isSubmitting} icon={<LogIn aria-hidden="true" size={16} />} type="submit" variant="primary">
          <span>{isSubmitting ? '登录中' : '登录'}</span>
        </Button>
      </form>
    </main>
  )
}

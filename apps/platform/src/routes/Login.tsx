import { FormEvent, useState } from 'react'
import { LogIn } from 'lucide-react'

import { getCurrentAccount, login, type CurrentAccount } from '../api'
import { safeNextPath } from './loginNextPath'

interface LoginProps {
  onAuthenticated: (account: CurrentAccount) => void
}

export function Login({ onAuthenticated }: LoginProps) {
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [isSubmitting, setIsSubmitting] = useState(false)

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setIsSubmitting(true)
    setError('')

    try {
      await login(username, password)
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
          <input autoComplete="username" value={username} onChange={(event) => setUsername(event.target.value)} />
        </label>
        <label>
          密码
          <input
            autoComplete="current-password"
            type="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
        </label>
        {error ? <p className="error-message">{error}</p> : null}
        <button className="primary-button" disabled={isSubmitting || !username || !password} type="submit">
          <LogIn aria-hidden="true" size={16} />
          <span>{isSubmitting ? '登录中' : '登录'}</span>
        </button>
      </form>
    </main>
  )
}

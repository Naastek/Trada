import { FormEvent, useState } from 'react'
import { LogIn } from 'lucide-react'

import { getCurrentAccount, login, type PublicAccount } from '../api'
import { safeNextPath } from './loginNextPath'

interface LoginProps {
  onAuthenticated: (account: PublicAccount) => void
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
        throw new Error('Login session was not created')
      }

      const nextPath = safeNextPath(new URLSearchParams(window.location.search).get('next'))

      if (nextPath) {
        window.location.assign(nextPath)
        return
      }

      onAuthenticated(response.account)
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : 'Login failed')
    } finally {
      setIsSubmitting(false)
    }
  }

  return (
    <main className="login-shell">
      <form className="login-panel" onSubmit={(event) => void submit(event)}>
        <p className="eyebrow">Trada Platform</p>
        <h1>PassAuth Login</h1>
        <label>
          Username
          <input autoComplete="username" value={username} onChange={(event) => setUsername(event.target.value)} />
        </label>
        <label>
          Password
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
          <span>{isSubmitting ? 'Signing in' : 'Sign in'}</span>
        </button>
      </form>
    </main>
  )
}

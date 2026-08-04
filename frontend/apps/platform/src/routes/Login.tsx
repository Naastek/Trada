import { FormEvent, useState } from 'react'
import { LogIn } from 'lucide-react'
import { Button } from '@trada/ui/controls'

import { getCurrentAccount, login, verifyMfaLogin, type CurrentAccount } from '../api'
import {
  DEFAULT_LOGIN_DESTINATION_PATH,
  isPassAuthNextPath,
  loginDefaultDestinationPath,
  loginDestinationsForNextPath,
  loginDestinationLaunchUrl,
  safeNextPath,
} from './loginNextPath'

interface LoginProps {
  onAuthenticated: (account: CurrentAccount) => void
}

export function Login({ onAuthenticated }: LoginProps) {
  const requestedNextPath = safeNextPath(new URLSearchParams(window.location.search).get('next'))
  const destinationOptions = loginDestinationsForNextPath(requestedNextPath)
  const initialDestination = loginDefaultDestinationPath(requestedNextPath)
  const [error, setError] = useState('')
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [selectedDestination, setSelectedDestination] = useState(initialDestination)
  const [mfaChallenge, setMfaChallenge] = useState<{
    challengeToken: string
    destination: string
    username: string
  } | null>(null)
  const showDestinationSelector = destinationOptions.some((destination) => destination.path === selectedDestination)
  const errorMessageClassName = error
    ? 'error-message login-error-message'
    : 'error-message login-error-message login-error-message--empty'

  function finishAuthenticatedLogin(account: CurrentAccount, nextPath: string) {
    if (account.mustChangePassword || isPassAuthNextPath(nextPath)) {
      onAuthenticated(account)
      return
    }
    window.location.assign(loginDestinationLaunchUrl(nextPath))
  }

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
      const loginResponse = await login(submittedUsername, submittedPassword)
      const nextPath = safeNextPath(String(formData.get('destination') ?? '')) ?? DEFAULT_LOGIN_DESTINATION_PATH

      if ('mfaRequired' in loginResponse) {
        setMfaChallenge({
          challengeToken: loginResponse.challengeToken,
          destination: nextPath,
          username: submittedUsername,
        })
        return
      }
      const response = await getCurrentAccount()

      if (!response.account) {
        throw new Error('登录会话未创建')
      }

      finishAuthenticatedLogin(response.account, nextPath)
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : '登录失败')
    } finally {
      setIsSubmitting(false)
    }
  }

  async function submitMfa(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!mfaChallenge) return
    const formData = new FormData(event.currentTarget)
    const code = String(formData.get('code') ?? '').trim()
    if (!code) {
      setError('请输入身份验证器验证码或恢复码')
      return
    }
    setError('')
    setIsSubmitting(true)
    try {
      const response = await verifyMfaLogin(mfaChallenge.challengeToken, code)
      finishAuthenticatedLogin(response.account, mfaChallenge.destination)
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : '双重验证失败')
    } finally {
      setIsSubmitting(false)
    }
  }

  if (mfaChallenge) {
    return (
      <main className="login-shell">
        <form className="login-panel" onSubmit={(event) => void submitMfa(event)}>
          <p className="eyebrow">PASSAUTH</p>
          <h1>双重验证</h1>
          <p className="summary-copy">正在登录 {mfaChallenge.username}。请输入身份验证器中的 6 位验证码，也可以使用一个恢复码。</p>
          <label>
            验证码或恢复码
            <input autoComplete="one-time-code" name="code" />
          </label>
          <p aria-live="polite" className={errorMessageClassName}>{error}</p>
          <Button disabled={isSubmitting} type="submit" variant="primary">
            {isSubmitting ? '正在验证' : '验证并登录'}
          </Button>
          <Button onClick={() => {
            setMfaChallenge(null)
            setError('')
          }}>
            返回密码登录
          </Button>
        </form>
      </main>
    )
  }

  return (
    <main className="login-shell">
      <form className="login-panel login-panel--with-destinations" onSubmit={(event) => void submit(event)}>
        <p className="eyebrow">TRADA</p>
        <h1>登录</h1>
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
        {showDestinationSelector ? (
          <fieldset className="login-destination-group" role="radiogroup">
            <legend>登录后打开</legend>
            <div className="login-destination-grid" aria-label="软件选择">
              {destinationOptions.map((destination) => (
                <label className="login-destination-option" key={destination.id}>
                  <input
                    checked={selectedDestination === destination.path}
                    name="destination"
                    type="radio"
                    value={destination.path}
                    onChange={(event) => setSelectedDestination(event.currentTarget.value)}
                  />
                  <span>
                    <strong>{destination.label}</strong>
                    <small>{destination.description}</small>
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
        ) : (
          <input name="destination" type="hidden" value={selectedDestination} />
        )}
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

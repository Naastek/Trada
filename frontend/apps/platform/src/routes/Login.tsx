import { FormEvent, useState } from 'react'
import { LogIn } from 'lucide-react'
import { Button } from '@trada/ui/controls'

import { getCurrentAccount, login, type CurrentAccount } from '../api'
import {
  LOGIN_APP_DESTINATIONS,
  loginDestinationLaunchUrl,
  nextPathLabel,
  safeNextPath,
} from './loginNextPath'

interface LoginProps {
  onAuthenticated: (account: CurrentAccount) => void
}

const RETURN_DESTINATION_VALUE = '__return__'

export function Login({ onAuthenticated }: LoginProps) {
  const requestedNextPath = safeNextPath(new URLSearchParams(window.location.search).get('next'))
  const primaryDestinationLabel = requestedNextPath ? '回到登录前页面' : '进入 PassAuth 账号中心'
  const primaryDestinationDescription = requestedNextPath
    ? `${nextPathLabel(requestedNextPath)} · ${requestedNextPath}`
    : '登录后打开账号和权限中心'
  const [error, setError] = useState('')
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [selectedDestination, setSelectedDestination] = useState(RETURN_DESTINATION_VALUE)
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

      if (response.account.mustChangePassword) {
        onAuthenticated(response.account)
        return
      }

      const submittedDestination = String(formData.get('destination') ?? RETURN_DESTINATION_VALUE)
      const nextPath = submittedDestination === RETURN_DESTINATION_VALUE
        ? requestedNextPath
        : safeNextPath(submittedDestination)

      if (nextPath) {
        window.location.assign(loginDestinationLaunchUrl(nextPath))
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
      <form className="login-panel login-panel--with-destinations" onSubmit={(event) => void submit(event)}>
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
        <fieldset className="login-destination-group" aria-describedby="login-destination-hint" role="radiogroup">
          <legend>登录后打开</legend>
          <p id="login-destination-hint">默认优先回到登录前页面；也可以直接进入任一软件。</p>
          <label className="login-destination-option login-destination-option--primary">
            <input
              checked={selectedDestination === RETURN_DESTINATION_VALUE}
              name="destination"
              type="radio"
              value={RETURN_DESTINATION_VALUE}
              onChange={(event) => setSelectedDestination(event.currentTarget.value)}
            />
            <span>
              <strong>{primaryDestinationLabel}</strong>
              <small>{primaryDestinationDescription}</small>
            </span>
          </label>
          <div className="login-destination-grid" aria-label="软件选择">
            {LOGIN_APP_DESTINATIONS.map((destination) => (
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

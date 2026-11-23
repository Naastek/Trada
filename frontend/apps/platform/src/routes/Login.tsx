import { FormEvent, useState } from 'react'
import { ArrowRight, LogIn, LogOut } from 'lucide-react'
import {
  formatAppReleaseVersionLabel,
  formatTradaReleaseVersionLabel,
  TRADA_RELEASE_VERSION,
} from '@trada/shared/releaseVersions'
import { CheckboxField } from '@trada/ui/form'
import { Button } from '@trada/ui/controls'
import { groupAppSwitchOptions, type TradaAppKey } from '@trada/ui/appSwitch'
import { RadioGroup } from '@trada/ui/radio'

import { requestErrorMessage, getCurrentAccount, login, logout, SESSION_EXPIRED_EVENT, type CurrentAccount } from '../api'
import { notifySessionRevoked } from '@trada/ui/sessionGuard'
import {
  isPassAuthNextPath,
  loginDefaultAvailableDestinationPath,
  loginDestinationIsAvailable,
  loginDestinationsForNextPath,
  loginDestinationLaunchUrl,
  loginPickerUrlForLocation,
  safeNextPath,
} from './loginNextPath'

interface LoginProps {
  initialAccount?: CurrentAccount | null
  onAuthenticated: (account: CurrentAccount) => void
  onCredentialsVerified: (account: CurrentAccount) => void
  onSessionCleared: () => void
  onSessionUpdated: (account: CurrentAccount) => void
}

function accountLabel(account: CurrentAccount) {
  const displayName = account.displayName.trim()
  return displayName && displayName !== account.username ? `${displayName}（${account.username}）` : account.username
}

export function Login({ initialAccount = null, onAuthenticated, onCredentialsVerified, onSessionCleared, onSessionUpdated }: LoginProps) {
  const requestedNextPath = safeNextPath(new URLSearchParams(window.location.search).get('next'))
  const destinationOptions = loginDestinationsForNextPath(requestedNextPath)
  const [error, setError] = useState('')
  const [trustDevice, setTrustDevice] = useState(false)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [authenticatedAccount, setAuthenticatedAccount] = useState<CurrentAccount | null>(initialAccount)
  const [selectedDestination, setSelectedDestination] = useState(() => (
    initialAccount ? loginDefaultAvailableDestinationPath(initialAccount, requestedNextPath) : ''
  ))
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
      await login(submittedUsername, submittedPassword, trustDevice)
      const response = await getCurrentAccount()

      if (!response.account) {
        throw new Error('登录会话未创建')
      }

      if (response.account.mustChangePassword) {
        onAuthenticated(response.account)
        return
      }

      const pickerUrl = loginPickerUrlForLocation(window.location)
      window.history.replaceState(null, '', pickerUrl)
      const pickerNextPath = safeNextPath(new URLSearchParams(window.location.search).get('next'))
      setAuthenticatedAccount(response.account)
      setSelectedDestination(loginDefaultAvailableDestinationPath(response.account, pickerNextPath))
      onCredentialsVerified(response.account)
    } catch (requestError) {
      setError(requestErrorMessage(requestError, '登录失败'))
    } finally {
      setIsSubmitting(false)
    }
  }

  async function openDestination() {
    if (!authenticatedAccount || !selectedDestination) return

    setError('')
    setIsSubmitting(true)

    try {
      const response = await getCurrentAccount()

      if (!response.account) {
        setAuthenticatedAccount(null)
        setSelectedDestination('')
        setError('登录状态已失效，请重新登录')
        onSessionCleared()
        window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT))
        return
      }

      if (response.account.mustChangePassword) {
        onAuthenticated(response.account)
        return
      }

      if (response.account.id !== authenticatedAccount.id) {
        setAuthenticatedAccount(response.account)
        setSelectedDestination(loginDefaultAvailableDestinationPath(response.account, requestedNextPath))
        setError('登录身份已变更，请重新选择软件')
        onSessionUpdated(response.account)
        return
      }

      if (!loginDestinationIsAvailable(response.account, selectedDestination)) {
        setAuthenticatedAccount(response.account)
        setSelectedDestination(loginDefaultAvailableDestinationPath(response.account, requestedNextPath))
        setError('该软件尚未开通，请选择已开通的软件')
        onSessionUpdated(response.account)
        return
      }

      if (isPassAuthNextPath(selectedDestination)) {
        window.history.replaceState(null, '', selectedDestination)
        onAuthenticated(response.account)
        return
      }

      window.location.assign(loginDestinationLaunchUrl(selectedDestination))
    } catch (requestError) {
      setError(requestErrorMessage(requestError, '无法确认登录状态'))
    } finally {
      setIsSubmitting(false)
    }
  }

  async function switchAccount() {
    setError('')
    setIsSubmitting(true)

    try {
      await logout()
      notifySessionRevoked()
      setAuthenticatedAccount(null)
      setTrustDevice(false)
      setSelectedDestination('')
      onSessionCleared()
    } catch (requestError) {
      setError(requestErrorMessage(requestError, '退出失败，请重试'))
    } finally {
      setIsSubmitting(false)
    }
  }

  if (authenticatedAccount) {
    const destinationGroups = groupAppSwitchOptions(destinationOptions.map((destination) => ({
      ...destination,
      key: destination.id as TradaAppKey,
    })))

    return (
      <main className="login-shell">
        <section aria-labelledby="software-picker-title" className="login-panel login-panel--with-destinations">
          <p className="eyebrow">TRADA</p>
          <h1 id="software-picker-title">选择要打开的软件</h1>
          <p className="login-selector-account">当前账号：{accountLabel(authenticatedAccount)}</p>
          <fieldset className="login-destination-group" disabled={isSubmitting}>
            <legend className="sr-only">软件选择</legend>
            <RadioGroup
              ariaLabel="软件选择"
              className="login-destination-grid"
              columns={2}
              disabled={isSubmitting}
              groups={destinationGroups.map((group) => ({
                key: group.key,
                label: <>
                  <span className="login-destination-category-name">{group.label}</span>
                </>,
                values: group.options.map((destination) => destination.path),
              }))}
              options={destinationOptions.map((destination) => {
                const enabled = loginDestinationIsAvailable(authenticatedAccount, destination.path)
                return {
                  value: destination.path,
                  label: destination.description,
                  description: <>{destination.label}{enabled ? null : ' · 未开通'}</>,
                  disabled: !enabled,
                }
              })}
              value={selectedDestination}
              onChange={setSelectedDestination}
            />
          </fieldset>
          <p aria-live="polite" className={errorMessageClassName}>{error}</p>
          <div className="login-selector-actions">
            <Button disabled={isSubmitting || !selectedDestination} icon={<ArrowRight aria-hidden="true" size={16} />} type="button" variant="primary" onClick={() => void openDestination()} loading={isSubmitting} loadingLabel="正在确认">
              <span>{'打开软件'}</span>
            </Button>
            <Button disabled={isSubmitting} icon={<LogOut aria-hidden="true" size={16} />} type="button" onClick={() => void switchAccount()}>
              <span>切换账号</span>
            </Button>
          </div>
        </section>
      </main>
    )
  }

  return (
    <main className="login-shell">
      <form className="login-panel" onSubmit={(event) => void submit(event)}>
        <p className="eyebrow">TRADA</p>
        <h1>登录</h1>
        <label className="passauth-field">
          用户名
          <input className="passauth-text-input" autoComplete="username" name="username" />
        </label>
        <label className="passauth-field">
          密码
          <input
            className="passauth-text-input"
            autoComplete="current-password"
            name="password"
            type="password"
          />
        </label>
        <CheckboxField checked={trustDevice} onCheckedChange={setTrustDevice} disabled={isSubmitting}
          label="信任此设备"
          description="仅在自己的浏览器或已安装的 Trada 中勾选。连续 30 天未使用后需重新登录。"
        />
        <p
          aria-label={`Trada 版本 ${formatAppReleaseVersionLabel(TRADA_RELEASE_VERSION)}`}
          className="login-version"
        >
          {formatTradaReleaseVersionLabel()}
        </p>
        <p
          aria-live="polite"
          className={errorMessageClassName}
        >
          {error}
        </p>
        <Button disabled={isSubmitting} icon={<LogIn aria-hidden="true" size={16} />} type="submit" variant="primary" loading={isSubmitting} loadingLabel="登录中">
          <span>{'登录'}</span>
        </Button>
      </form>
    </main>
  )
}

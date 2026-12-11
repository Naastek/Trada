import { FormEvent, useState } from 'react'
import { LogIn, ShieldCheck } from 'lucide-react'
import {
  formatAppReleaseVersionLabel,
  formatTradaReleaseVersionLabel,
  TRADA_RELEASE_VERSION,
} from '@trada/shared/releaseVersions'
import { CheckboxField } from '@trada/ui/form'
import { Button } from '@trada/ui/controls'
import { CharWaveCanvas } from '@trada/ui/motion'

import { requestErrorMessage, getCurrentAccount, login, type CurrentAccount } from '../api'
import { useDocumentThemeScheme } from '../components/useDocumentThemeScheme'

interface LoginProps {
  onAuthenticated: (account: CurrentAccount, options?: { trustDevice?: boolean }) => void
}

export function Login({ onAuthenticated }: LoginProps) {
  const scheme = useDocumentThemeScheme()
  const [error, setError] = useState('')
  const [trustDevice, setTrustDevice] = useState(false)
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
      await login(submittedUsername, submittedPassword, trustDevice)
      const response = await getCurrentAccount()

      if (!response.account) {
        throw new Error('登录会话未创建')
      }

      onAuthenticated(response.account, { trustDevice })
    } catch (requestError) {
      setError(requestErrorMessage(requestError, '登录失败'))
    } finally {
      setIsSubmitting(false)
    }
  }

  return (
    <main className="login-shell">
      <CharWaveCanvas className="login-shell__wave" mode="flow" scheme={scheme} />
      <form className="login-panel" data-bg-shield="true" onSubmit={(event) => void submit(event)}>
        <p className="eyebrow login-panel__eyebrow">
          <span>TRADA</span>
          <span className="login-panel__brand">
            <ShieldCheck aria-hidden="true" size={14} strokeWidth={1.7} />
            <span>PassAuth</span>
          </span>
        </p>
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

import { useState, type FormEvent } from 'react'
import { Button } from '@trada/ui/controls'
import { ErrorState, SuccessState } from '@trada/ui/states'

import { completeMfaEnrollment, startMfaEnrollment } from '../api'

interface MfaEnrollmentProps {
  username: string
  onComplete: () => void
  onLogout: () => void
}

export function MfaEnrollment({ username, onComplete, onLogout }: MfaEnrollmentProps) {
  const [currentPassword, setCurrentPassword] = useState('')
  const [setup, setSetup] = useState<{ secret: string; otpauthUri: string } | null>(null)
  const [code, setCode] = useState('')
  const [recoveryCodes, setRecoveryCodes] = useState<string[]>([])
  const [error, setError] = useState('')
  const [isSaving, setIsSaving] = useState(false)

  async function start(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError('')
    setIsSaving(true)
    try {
      setSetup(await startMfaEnrollment(currentPassword))
      setCurrentPassword('')
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : '无法开始双重验证设置')
    } finally {
      setIsSaving(false)
    }
  }

  async function complete(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError('')
    setIsSaving(true)
    try {
      const result = await completeMfaEnrollment(code)
      setRecoveryCodes(result.recoveryCodes)
      setCode('')
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : '验证码校验失败')
    } finally {
      setIsSaving(false)
    }
  }

  return (
    <main className="login-shell">
      <section className="login-panel mfa-enrollment-panel" aria-labelledby="mfa-enrollment-title">
        <p className="eyebrow">PASSAUTH</p>
        <h1 id="mfa-enrollment-title">设置管理员双重验证</h1>
        <p className="summary-copy">管理员必须使用身份验证器完成第二重校验后才能进入账号中心。</p>

        {recoveryCodes.length > 0 ? (
          <div className="mfa-recovery-result">
            <SuccessState message="双重验证已启用。恢复码每个只能使用一次，请离线安全保存。" />
            <ul aria-label="恢复码">
              {recoveryCodes.map((recoveryCode) => <li key={recoveryCode}>{recoveryCode}</li>)}
            </ul>
            <Button variant="primary" onClick={onComplete}>我已安全保存，重新登录</Button>
          </div>
        ) : setup ? (
          <form className="mfa-setup-form" onSubmit={(event) => void complete(event)}>
            <p>在身份验证器中选择“手动输入密钥”，账号填写 <strong>{username}</strong>。</p>
            <div className="mfa-secret-block">
              <span>设置密钥</span>
              <code>{setup.secret}</code>
            </div>
            <details>
              <summary>显示 otpauth 配置地址</summary>
              <code className="mfa-uri">{setup.otpauthUri}</code>
            </details>
            <label>
              身份验证器验证码
              <input
                autoComplete="one-time-code"
                inputMode="numeric"
                maxLength={6}
                value={code}
                onChange={(event) => setCode(event.currentTarget.value.replaceAll(/\D/g, ''))}
              />
            </label>
            <Button disabled={code.length !== 6 || isSaving} type="submit" variant="primary">
              {isSaving ? '正在启用' : '启用双重验证'}
            </Button>
          </form>
        ) : (
          <form className="mfa-setup-form" onSubmit={(event) => void start(event)}>
            <input autoComplete="username" hidden readOnly value={username} />
            <label>
              当前密码
              <input
                autoComplete="current-password"
                type="password"
                value={currentPassword}
                onChange={(event) => setCurrentPassword(event.currentTarget.value)}
              />
            </label>
            <Button disabled={!currentPassword || isSaving} type="submit" variant="primary">
              {isSaving ? '正在准备' : '开始设置'}
            </Button>
          </form>
        )}
        {error ? <ErrorState message={error} /> : null}
        {recoveryCodes.length === 0 ? <Button onClick={onLogout}>退出登录</Button> : null}
      </section>
    </main>
  )
}

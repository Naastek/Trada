// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'

import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { MfaEnrollment } from './MfaEnrollment'
import { completeMfaEnrollment, startMfaEnrollment } from '../api'

vi.mock('../api', () => ({
  startMfaEnrollment: vi.fn(),
  completeMfaEnrollment: vi.fn(),
}))

describe('MfaEnrollment', () => {
  beforeEach(() => {
    vi.mocked(startMfaEnrollment).mockResolvedValue({
      secret: 'JBSWY3DPEHPK3PXP',
      otpauthUri: 'otpauth://totp/Trada',
    })
    vi.mocked(completeMfaEnrollment).mockResolvedValue({
      recoveryCodes: ['ABCD-EFGH-IJKL', 'MNOP-QRST-UVWX'],
    })
  })

  it('guides an administrator through setup and one-time recovery code capture', async () => {
    const user = userEvent.setup()
    const onComplete = vi.fn()
    render(<MfaEnrollment username="admin" onComplete={onComplete} onLogout={vi.fn()} />)

    await user.type(screen.getByLabelText('当前密码'), 'AdminPassword123')
    await user.click(screen.getByRole('button', { name: '开始设置' }))
    expect(await screen.findByText('JBSWY3DPEHPK3PXP')).toBeInTheDocument()

    await user.type(screen.getByLabelText('身份验证器验证码'), '123456')
    await user.click(screen.getByRole('button', { name: '启用双重验证' }))
    expect(await screen.findByText('ABCD-EFGH-IJKL')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '我已安全保存，重新登录' }))
    expect(onComplete).toHaveBeenCalledOnce()
  })
})

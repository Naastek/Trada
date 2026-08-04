// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'

import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { PasswordStrength } from './PasswordStrength'

describe('PasswordStrength', () => {
  it('updates the strength and missing requirements for the entered password', () => {
    const { rerender } = render(<PasswordStrength password="short" />)

    expect(screen.getByRole('meter', { name: '密码强度' })).toHaveAttribute('aria-valuenow', '1')
    expect(screen.getByText('缺少：至少 12 个字符')).toBeInTheDocument()
    expect(screen.getByText('缺少：至少 1 个大写字母')).toBeInTheDocument()
    expect(screen.getByText('缺少：至少 1 个数字')).toBeInTheDocument()

    rerender(<PasswordStrength password="SecurePass123" />)

    expect(screen.getByRole('meter', { name: '密码强度' })).toHaveAttribute('aria-valuenow', '4')
    expect(screen.getByText('密码强度：强')).toBeInTheDocument()
    expect(screen.queryByText(/^缺少：/)).not.toBeInTheDocument()
  })
})

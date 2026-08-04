import { describe, expect, it } from 'vitest'

import { evaluatePassword } from '../src/passwordPolicy'

describe('PassAuth password policy', () => {
  it('reports every missing requirement while the user types', () => {
    expect(evaluatePassword('short')).toEqual({
      accepted: false,
      score: 1,
      requirements: [
        { key: 'length', label: '至少 12 个字符', met: false },
        { key: 'lowercase', label: '至少 1 个小写字母', met: true },
        { key: 'uppercase', label: '至少 1 个大写字母', met: false },
        { key: 'number', label: '至少 1 个数字', met: false },
      ],
    })
  })

  it('accepts a password only after all required categories are present', () => {
    expect(evaluatePassword('SecurePass123')).toMatchObject({
      accepted: true,
      score: 4,
    })
  })
})

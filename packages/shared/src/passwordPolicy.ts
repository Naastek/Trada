export const PASSWORD_MIN_LENGTH = 12

export type PasswordRequirementKey = 'length' | 'lowercase' | 'uppercase' | 'number'

export interface PasswordRequirementResult {
  key: PasswordRequirementKey
  label: string
  met: boolean
}

export interface PasswordEvaluation {
  accepted: boolean
  score: number
  requirements: PasswordRequirementResult[]
}

export function evaluatePassword(password: string): PasswordEvaluation {
  const requirements: PasswordRequirementResult[] = [
    { key: 'length', label: `至少 ${PASSWORD_MIN_LENGTH} 个字符`, met: password.length >= PASSWORD_MIN_LENGTH },
    { key: 'lowercase', label: '至少 1 个小写字母', met: /[a-z]/.test(password) },
    { key: 'uppercase', label: '至少 1 个大写字母', met: /[A-Z]/.test(password) },
    { key: 'number', label: '至少 1 个数字', met: /[0-9]/.test(password) },
  ]

  const score = requirements.filter((requirement) => requirement.met).length
  return {
    accepted: score === requirements.length,
    score,
    requirements,
  }
}

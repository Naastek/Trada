import { evaluatePassword } from '@trada/shared/passwordPolicy'

export function PasswordStrength({ password }: { password: string }) {
  const evaluation = evaluatePassword(password)
  const label = evaluation.score === 4 ? '强' : evaluation.score >= 3 ? '中等' : '弱'

  return (
    <div className="password-strength" aria-live="polite">
      <div className="password-strength-heading">
        <span>密码强度：{label}</span>
        <span>{evaluation.score}/4</span>
      </div>
      <div
        aria-label="密码强度"
        aria-valuemax={4}
        aria-valuemin={0}
        aria-valuenow={evaluation.score}
        className={`password-strength-meter password-strength-meter--${evaluation.score}`}
        role="meter"
      >
        <span style={{ width: `${evaluation.score * 25}%` }} />
      </div>
      <ul className="password-requirement-list">
        {evaluation.requirements.map((requirement) => (
          <li className={requirement.met ? 'is-met' : 'is-missing'} key={requirement.key}>
            {requirement.met ? `已满足：${requirement.label}` : `缺少：${requirement.label}`}
          </li>
        ))}
      </ul>
    </div>
  )
}

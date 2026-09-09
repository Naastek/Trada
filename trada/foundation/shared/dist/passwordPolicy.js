export const PASSWORD_MIN_LENGTH = 12;
export function evaluatePassword(password) {
    const requirements = [
        { key: 'length', label: `至少 ${PASSWORD_MIN_LENGTH} 个字符`, met: password.length >= PASSWORD_MIN_LENGTH },
        { key: 'lowercase', label: '至少 1 个小写字母', met: /[a-z]/.test(password) },
        { key: 'uppercase', label: '至少 1 个大写字母', met: /[A-Z]/.test(password) },
        { key: 'number', label: '至少 1 个数字', met: /[0-9]/.test(password) },
    ];
    const score = requirements.filter((requirement) => requirement.met).length;
    return {
        accepted: score === requirements.length,
        score,
        requirements,
    };
}

export const TEST_ONLY_PASSWORDS = {
  admin: 'TestOnly::Stoka::Admin::Password-47',
  compatibleUser: 'TestOnly::Stoka::Compatible::Password-48',
} as const

export const TEST_ONLY_ADMIN_PASSWORD = TEST_ONLY_PASSWORDS.admin
export const TEST_ONLY_COMPATIBLE_USER_PASSWORD = TEST_ONLY_PASSWORDS.compatibleUser

export const TEST_ONLY_COMPATIBLE_USER_PASSWORDS: Record<string, string> = Object.fromEntries(
  ['junyu', 'AAstar', 'KPNSG', 'jessie', 'lizizhao', 'liangpan', 'johnson', 'wenjing']
    .map((username) => [username, TEST_ONLY_COMPATIBLE_USER_PASSWORD]),
)

export const TEST_ONLY_SEED_OPTIONS = {
  adminPassword: TEST_ONLY_ADMIN_PASSWORD,
  compatibleUserPasswords: TEST_ONLY_COMPATIBLE_USER_PASSWORDS,
  platformAuthMode: 'bridge',
} as const

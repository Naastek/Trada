import type { PublicAccount } from './api'

export const FAPIAO_SHARED_TOOL = {
  key: 'fapiaorule',
  label: 'Fapiao',
  accessDescription: '共享工具 · 符合 PassAuth 访问条件的账号自动可用',
} as const

interface SharedToolAccessAccount {
  status: PublicAccount['status']
  mustChangePassword: PublicAccount['mustChangePassword']
}

export function getFapiaoAccessState(account: SharedToolAccessAccount) {
  if (account.status !== 'active') {
    return {
      available: false,
      accessibleLabel: 'Fapiao 不可使用（账号已停用）',
      statusLabel: '账号已停用',
    } as const
  }

  if (account.mustChangePassword) {
    return {
      available: false,
      accessibleLabel: 'Fapiao 不可使用（需先修改密码）',
      statusLabel: '需先修改密码',
    } as const
  }

  return {
    available: true,
    accessibleLabel: 'Fapiao 可使用',
    statusLabel: '可使用',
  } as const
}

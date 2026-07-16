import type { PublicAccount } from './api'

export const FAPIAO_SHARED_TOOL = {
  key: 'fapiaorule',
  label: 'Fapiao',
  accessDescription: '共享工具 · 启用的 PassAuth 账号自动开通',
} as const

interface SharedToolAccessAccount {
  status: PublicAccount['status']
}

export function getFapiaoAccessState(account: SharedToolAccessAccount) {
  if (account.status !== 'active') {
    return {
      available: false,
      accessibleLabel: 'Fapiao 未开通（账号已停用）',
      statusLabel: '账号已停用',
    } as const
  }

  return {
    available: true,
    accessibleLabel: 'Fapiao 已开通',
    statusLabel: '已开通',
  } as const
}

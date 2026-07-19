import { TRADA_DEPLOY_BASE_PATHS } from '@trada/shared/runtimeTopology'

export type TradaAppKey = 'formdesk' | 'stoka' | 'seal' | 'fapiaorule' | 'expenses' | 'passauth'

export type TradaAppSwitchOption = {
  key: TradaAppKey
  href: string
  label: string
  description: string
}

export const TRADA_APP_SWITCH_OPTIONS: readonly TradaAppSwitchOption[] = [
  { key: 'formdesk', href: TRADA_DEPLOY_BASE_PATHS.formdesk, label: 'FormDesk', description: '制单' },
  { key: 'stoka', href: TRADA_DEPLOY_BASE_PATHS.stoka, label: 'Stoka', description: '计划' },
  { key: 'seal', href: TRADA_DEPLOY_BASE_PATHS.seal, label: 'Seal', description: '用印' },
  { key: 'fapiaorule', href: TRADA_DEPLOY_BASE_PATHS.fapiaorule, label: 'Fapiao', description: '发票' },
  { key: 'expenses', href: TRADA_DEPLOY_BASE_PATHS.expenses, label: 'Expenses', description: '报销' },
  { key: 'passauth', href: TRADA_DEPLOY_BASE_PATHS.passauth, label: 'PassAuth', description: '账号' },
]

export function appSwitchOptionsFor(currentApp: TradaAppKey) {
  return TRADA_APP_SWITCH_OPTIONS.map((option) => ({
    ...option,
    current: option.key === currentApp,
  }))
}

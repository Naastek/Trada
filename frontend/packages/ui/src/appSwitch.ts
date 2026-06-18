export type TradaAppKey = 'formdesk' | 'stoka' | 'seal' | 'passauth'

export type TradaAppSwitchOption = {
  key: TradaAppKey
  href: string
  label: string
  description: string
}

export const TRADA_APP_SWITCH_OPTIONS: readonly TradaAppSwitchOption[] = [
  { key: 'formdesk', href: '/formdesk/', label: 'FormDesk', description: '制单' },
  { key: 'stoka', href: '/stoka/', label: 'Stoka', description: '计划' },
  { key: 'seal', href: '/seal/', label: 'Seal', description: '用印' },
  { key: 'passauth', href: '/passauth/', label: 'PassAuth', description: '账号' },
]

export function appSwitchOptionsFor(currentApp: TradaAppKey) {
  return TRADA_APP_SWITCH_OPTIONS.map((option) => ({
    ...option,
    current: option.key === currentApp,
  }))
}

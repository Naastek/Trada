import {
  RUNTIME_ENABLED_APPS,
  type AppKey,
  type RuntimeEnabledAppKey,
} from '@trada/shared/appManifest'

export type TradaAppKey = RuntimeEnabledAppKey

export type TradaAppSwitchOption = {
  key: TradaAppKey
  href: string
  label: string
  description: string
}

type AppSwitchPresentation = {
  label?: string
  description: string
  order: number
}

const APP_SWITCH_PRESENTATION = {
  formdesk: { description: '制单', order: 10 },
  stoka: { description: '计划', order: 20 },
  seal: { description: '用印', order: 30 },
  expenses: { description: '报销', order: 40 },
  richer: { description: '管理会计', order: 50 },
  calculator: { description: '盈利测算', order: 60 },
  folio: { description: '资料中心', order: 65 },
  buttercheck: { label: 'Buttercheck', description: '为了黄油！', order: 66 },
  label: { description: '食品样品标签', order: 67 },
  passauth: { description: '账号', order: 70 },
} satisfies Record<RuntimeEnabledAppKey, AppSwitchPresentation>

type AppSwitchManifestEntry = {
  key: string
  label: string
  publicBasePath: string
  runtimeEnabled: boolean
}

export function buildTradaAppSwitchOptions(
  apps: readonly AppSwitchManifestEntry[] = RUNTIME_ENABLED_APPS,
): readonly TradaAppSwitchOption[] {
  return apps
    .filter((app) => app.runtimeEnabled)
    .map((app) => {
      const key = app.key as RuntimeEnabledAppKey
      const presentation = APP_SWITCH_PRESENTATION[key]
      if (!presentation) {
        throw new Error(`Runtime-enabled App ${app.key} is missing App switch presentation metadata`)
      }
      return {
        key,
        href: app.publicBasePath,
        label: 'label' in presentation ? presentation.label : app.label,
        description: presentation.description,
        order: presentation.order,
      }
    })
    .sort((left, right) => left.order - right.order)
    .map(({ order: _order, ...option }) => option)
}

export const TRADA_APP_SWITCH_OPTIONS = buildTradaAppSwitchOptions()

export function appSwitchOptionsFor(currentApp: AppKey) {
  return TRADA_APP_SWITCH_OPTIONS.map((option) => ({
    ...option,
    current: option.key === currentApp,
  }))
}

import {
  RUNTIME_ENABLED_APPS,
  getTradaApp,
  type AppKey,
  type RuntimeEnabledAppKey,
} from '@trada/shared/appManifest'

export type TradaAppKey = RuntimeEnabledAppKey

export const TRADA_OVERVIEW_PATH = '/trada/passauth/?view=overview'

export const TRADA_APP_CATEGORIES = [
  { key: 'tools', label: '效率工具', englishLabel: 'Tools' },
  { key: 'workflows', label: '流程办理', englishLabel: 'Workflows' },
  { key: 'management', label: '业务管理', englishLabel: 'Management' },
  { key: 'foundation', label: '基础服务', englishLabel: 'Foundation' },
] as const

type AppCategoryKey = typeof TRADA_APP_CATEGORIES[number]['key']

export type TradaAppSwitchOption = {
  key: TradaAppKey
  href: string
  label: string
  description: string
}

type AppSwitchPresentation = {
  category: AppCategoryKey
  order: number
}

const APP_SWITCH_PRESENTATION = {
  formdesk: { category: 'tools', order: 10 },
  calculator: { category: 'tools', order: 20 },
  buttercheck: { category: 'tools', order: 30 },
  label: { category: 'tools', order: 40 },
  expenses: { category: 'workflows', order: 50 },
  seal: { category: 'workflows', order: 60 },
  stoka: { category: 'management', order: 70 },
  pacta: { category: 'management', order: 75 },
  richer: { category: 'management', order: 80 },
  folio: { category: 'foundation', order: 90 },
  passauth: { category: 'foundation', order: 100 },
} satisfies Record<RuntimeEnabledAppKey, AppSwitchPresentation>

/** Presentation only: preserve the caller's authorized subset and omit empty groups. */
export function groupAppSwitchOptions<T extends { key: TradaAppKey }>(options: readonly T[]) {
  return TRADA_APP_CATEGORIES.map((category) => ({
    ...category,
    options: options
      .filter((option) => APP_SWITCH_PRESENTATION[option.key].category === category.key)
      .sort((left, right) => APP_SWITCH_PRESENTATION[left.key].order - APP_SWITCH_PRESENTATION[right.key].order),
  })).filter((category) => category.options.length > 0)
}

type AppSwitchManifestEntry = {
  key: string
  label: string
  chineseName: string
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
        label: app.label,
        description: app.chineseName,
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

export function appBrandFor(appKey: AppKey): { title: string; subtitle: string } {
  const app = getTradaApp(appKey)
  return { title: app.label, subtitle: app.chineseName }
}

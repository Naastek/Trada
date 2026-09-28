import {
  RUNTIME_ENABLED_APPS,
  type AppKey,
  type RuntimeEnabledAppKey,
} from '@trada/shared/appManifest'

export type TradaAppKey = RuntimeEnabledAppKey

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
  label?: string
  description: string
  category: AppCategoryKey
  order: number
}

const APP_SWITCH_PRESENTATION = {
  formdesk: { description: '制单', category: 'tools', order: 10 },
  calculator: { description: '盈利测算', category: 'tools', order: 20 },
  buttercheck: { label: 'Buttercheck', description: '为了黄油！', category: 'tools', order: 30 },
  label: { description: '样品标签', category: 'tools', order: 40 },
  expenses: { description: '报销', category: 'workflows', order: 50 },
  seal: { description: '用印', category: 'workflows', order: 60 },
  stoka: { description: '计划', category: 'management', order: 70 },
  richer: { description: '管理会计', category: 'management', order: 80 },
  folio: { description: '资料中心', category: 'foundation', order: 90 },
  passauth: { description: '账号', category: 'foundation', order: 100 },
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

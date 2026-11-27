import { getTradaApp } from '@trada/shared/appManifest'
import type { ModuleKey } from '@trada/shared/moduleAccess'
import type { AccountWithGrants, CapabilityApp, PactaRole, RoleTemplate } from '../api'

export type SoftwareCategory = '效率工具' | '流程办理' | '业务管理' | '基础服务'
export type SoftwareParadigm = 'role_scope' | 'capability'

export interface BusinessAppDescriptor {
  key: ModuleKey
  label: string
  cn: string
  paradigm: SoftwareParadigm
  category: SoftwareCategory
  dataBoundaryHint: string
}

export const BUSINESS_APPS: readonly BusinessAppDescriptor[] = [
  {
    key: 'formdesk',
    label: getTradaApp('formdesk').label,
    cn: '制单',
    paradigm: 'role_scope',
    category: '效率工具',
    dataBoundaryHint: '按细分权限与授权客户范围访问单据与主体资料；勾选「查看全部客户」可跨客户查阅。',
  },
  {
    key: 'stoka',
    label: getTradaApp('stoka').label,
    cn: '计划',
    paradigm: 'role_scope',
    category: '业务管理',
    dataBoundaryHint: '按细分权限与可见客户范围隔离计划、订单与船期视图；默认客户仅影响初始筛选。',
  },
  {
    key: 'pacta',
    label: getTradaApp('pacta').label,
    cn: '合同履约',
    paradigm: 'role_scope',
    category: '业务管理',
    dataBoundaryHint: '按细分权限与授权客户集团范围隔离合同与履约订单；勾选「查看全部客户集团」或留空表示全部集团。',
  },
  {
    key: 'richer',
    label: getTradaApp('richer').label,
    cn: '管理会计',
    paradigm: 'role_scope',
    category: '业务管理',
    dataBoundaryHint: '默认按组织汇报树查看本人及所有递归下属的采销业务；勾选「查看全局业务与毛利」可查阅全局经营数据。',
  },
  {
    key: 'seal',
    label: getTradaApp('seal').label,
    cn: '用印归档',
    paradigm: 'role_scope',
    category: '流程办理',
    dataBoundaryHint: '独立权限边界，不受组织汇报树影响；勾选「查看全局用印记录」可查看全员记录。',
  },
  {
    key: 'folio',
    label: getTradaApp('folio').label,
    cn: '资料中心',
    paradigm: 'capability',
    category: '基础服务',
    dataBoundaryHint: '共享全站主体与联系人主档；普通用户可按细分权限编辑资料，运维类操作仅系统管理员可用。',
  },
  {
    key: 'expenses',
    label: getTradaApp('expenses').label,
    cn: '费用报销',
    paradigm: 'capability',
    category: '流程办理',
    dataBoundaryHint: '报销批次严格按本人隔离，系统管理员亦不可查看他人私人报销草稿；规则配置仅系统管理员可改。',
  },
  {
    key: 'calculator',
    label: getTradaApp('calculator').label,
    cn: '盈利测算',
    paradigm: 'capability',
    category: '效率工具',
    dataBoundaryHint: '测算记录严格按本人隔离，系统管理员亦不读取他人私人测算记录。',
  },
  {
    key: 'buttercheck',
    label: getTradaApp('buttercheck').label,
    cn: '为了黄油！',
    paradigm: 'capability',
    category: '效率工具',
    dataBoundaryHint: '核对任务仅存于当前登录会话内存，不跨人或跨会话共享，退出后自动清空。',
  },
  {
    key: 'label',
    label: getTradaApp('label').label,
    cn: '样品标签',
    paradigm: 'capability',
    category: '效率工具',
    dataBoundaryHint: '只读引用 Folio 在用主体资料，标签模板严格按本人隔离。',
  },
] as const

export const BUSINESS_APP_BY_KEY: Record<ModuleKey, BusinessAppDescriptor> = Object.fromEntries(
  BUSINESS_APPS.map((app) => [app.key, app]),
) as Record<ModuleKey, BusinessAppDescriptor>

export const SOFTWARE_CATEGORIES: readonly SoftwareCategory[] = [
  '效率工具',
  '流程办理',
  '业务管理',
  '基础服务',
]

export const CAPABILITY_APP_KEYS: readonly CapabilityApp[] = [
  'folio',
  'expenses',
  'calculator',
  'buttercheck',
  'label',
]

export const PACTA_ROLE_OPTIONS: Array<{ value: PactaRole; label: string; description: string }> = [
  { value: 'dispatcher', label: '履约制单员', description: '按授权往来集团处理合同与履约单据' },
  { value: 'admin', label: '管理员', description: '管理 Pacta 全部往来集团、合同归组与 Pacta 设置' },
]

export function isCapabilityModule(key: ModuleKey): key is CapabilityApp {
  return (CAPABILITY_APP_KEYS as readonly string[]).includes(key)
}

export function accountDisplayName(account: { displayName?: string; username: string }): string {
  return account.displayName?.trim() || account.username
}

export function isModuleEnabledForAccount(account: Pick<AccountWithGrants, 'status' | 'isPlatformAdmin' | 'grants'>, key: ModuleKey): boolean {
  if (account.status === 'disabled') return false
  if (account.isPlatformAdmin) return true
  return account.grants.some((grant) => grant.moduleKey === key && grant.enabled)
}

export function enabledModulesCount(account: Pick<AccountWithGrants, 'status' | 'isPlatformAdmin' | 'grants'>): number {
  if (account.status === 'disabled') return 0
  if (account.isPlatformAdmin) return BUSINESS_APPS.length
  return BUSINESS_APPS.filter((app) => account.grants.some((grant) => grant.moduleKey === app.key && grant.enabled)).length
}

export function enabledModulesSummary(account: Pick<AccountWithGrants, 'status' | 'isPlatformAdmin' | 'grants'>): string {
  if (account.status === 'disabled') return '账号已停用，授权已冻结'
  if (account.isPlatformAdmin) return `全部 ${BUSINESS_APPS.length} 款业务软件（系统管理员继承）`
  const names = BUSINESS_APPS
    .filter((app) => account.grants.some((grant) => grant.moduleKey === app.key && grant.enabled))
    .map((app) => `${app.label} ${app.cn}`)
  return names.length > 0 ? `已开通：${names.join('、')}` : '尚未开通任何业务软件'
}

export type ActivityCategory = 'online' | 'trusted' | 'recent' | 'stale' | 'never' | 'disabled'

export interface ActivitySummary {
  category: ActivityCategory
  label: string
  isTrustedRenewal: boolean
  daysInactive: number | null
  tooltip: string
  sortScore: number
}

const DAY_MS = 24 * 60 * 60 * 1000
const STALE_DAYS = 30
const TRUSTED_GAP_MS = 5 * 60 * 1000

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n)
}

export function formatShortDateTime(iso: string | null | undefined, now = new Date()): string {
  if (!iso) return '从未登录'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  const timeStr = `${pad2(date.getHours())}:${pad2(date.getMinutes())}`
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const startOfDate = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
  const diffDays = Math.round((startOfToday - startOfDate) / DAY_MS)
  if (diffDays === 0) return `今天 ${timeStr}`
  if (diffDays === 1) return `昨天 ${timeStr}`
  if (date.getFullYear() === now.getFullYear()) {
    return `${pad2(date.getMonth() + 1)}/${pad2(date.getDate())} ${timeStr}`
  }
  return `${date.getFullYear()}/${pad2(date.getMonth() + 1)}/${pad2(date.getDate())}`
}

export function formatFullDateTime(iso: string | null | undefined): string {
  if (!iso) return '—'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`
}

export function classifyAccountActivity(
  account: Pick<AccountWithGrants, 'status' | 'isOnline' | 'lastActiveAt' | 'lastLoginAt' | 'lastLoginDevice'>,
  now = new Date(),
): ActivitySummary {
  const effectiveIso = account.lastActiveAt || account.lastLoginAt || null
  const effectiveTime = effectiveIso ? new Date(effectiveIso).getTime() : Number.NaN
  const loginTime = account.lastLoginAt ? new Date(account.lastLoginAt).getTime() : Number.NaN
  const deviceText = account.lastLoginDevice?.trim() ? `设备：${account.lastLoginDevice.trim()}` : ''
  const loginDetail = account.lastLoginAt ? `上次密码登录：${formatFullDateTime(account.lastLoginAt)}` : '尚无密码登录记录'
  const activeDetail = account.lastActiveAt ? `最近活跃：${formatFullDateTime(account.lastActiveAt)}` : ''

  const tooltipParts = [activeDetail, loginDetail, deviceText].filter(Boolean)
  const tooltip = tooltipParts.join(' · ')

  if (account.status === 'disabled') {
    const label = Number.isFinite(effectiveTime)
      ? `${new Date(effectiveTime).getFullYear()}/${pad2(new Date(effectiveTime).getMonth() + 1)}/${pad2(new Date(effectiveTime).getDate())}`
      : '从未登录'
    return {
      category: 'disabled',
      label,
      isTrustedRenewal: false,
      daysInactive: null,
      tooltip: `已停用 · ${tooltip}`,
      sortScore: Number.isFinite(effectiveTime) ? effectiveTime - 1e14 : -2e14,
    }
  }

  if (account.isOnline) {
    const timePart = Number.isFinite(effectiveTime)
      ? `${pad2(new Date(effectiveTime).getHours())}:${pad2(new Date(effectiveTime).getMinutes())}`
      : `${pad2(now.getHours())}:${pad2(now.getMinutes())}`
    return {
      category: 'online',
      label: `在线 ${timePart}`,
      isTrustedRenewal: false,
      daysInactive: 0,
      tooltip: `当前在线 · ${tooltip}`,
      sortScore: (Number.isFinite(effectiveTime) ? effectiveTime : now.getTime()) + 1e13,
    }
  }

  if (!Number.isFinite(effectiveTime)) {
    return {
      category: 'never',
      label: '从未登录',
      isTrustedRenewal: false,
      daysInactive: null,
      tooltip: '尚未完成首次登录',
      sortScore: -1e14,
    }
  }

  const daysInactive = Math.max(0, Math.floor((now.getTime() - effectiveTime) / DAY_MS))
  const isTrustedRenewal = Number.isFinite(loginTime) && effectiveTime - loginTime > TRUSTED_GAP_MS

  if (daysInactive > STALE_DAYS) {
    return {
      category: 'stale',
      label: `${daysInactive} 天未活跃`,
      isTrustedRenewal: false,
      daysInactive,
      tooltip,
      sortScore: effectiveTime,
    }
  }

  if (isTrustedRenewal) {
    return {
      category: 'trusted',
      label: formatShortDateTime(effectiveIso, now),
      isTrustedRenewal: true,
      daysInactive,
      tooltip: `信任设备免密续期活跃 · ${tooltip}`,
      sortScore: effectiveTime,
    }
  }

  return {
    category: 'recent',
    label: formatShortDateTime(effectiveIso, now),
    isTrustedRenewal: false,
    daysInactive,
    tooltip,
    sortScore: effectiveTime,
  }
}

export function templateOverrideSummary(
  account: Pick<AccountWithGrants, 'status' | 'isPlatformAdmin' | 'roleTemplateId' | 'grants' | 'templateGrantOverrides'>,
  template?: RoleTemplate | null,
): { count: number; items: string[] } {
  if (account.status === 'disabled' || account.isPlatformAdmin || !account.roleTemplateId) {
    return { count: 0, items: [] }
  }
  let extra = account.templateGrantOverrides?.extraModules ?? []
  let missing = account.templateGrantOverrides?.missingModules ?? []
  if (!account.templateGrantOverrides && template) {
    const tplSet = new Set<ModuleKey>(template.moduleKeys)
    const enabledSet = new Set<ModuleKey>(account.grants.filter((g) => g.enabled).map((g) => g.moduleKey))
    extra = account.grants.filter((g) => g.enabled && !tplSet.has(g.moduleKey)).map((g) => g.moduleKey)
    missing = template.moduleKeys.filter((k) => !enabledSet.has(k))
  }
  const items: string[] = [
    ...extra.map((k) => `多开 ${BUSINESS_APP_BY_KEY[k]?.label ?? k}`),
    ...missing.map((k) => `关闭 ${BUSINESS_APP_BY_KEY[k]?.label ?? k}`),
  ]
  return { count: items.length, items }
}

export function parseUserAgentDevice(userAgent: string): string {
  const ua = userAgent.trim()
  if (!ua) return '未知设备'
  const os = /iPhone|iPad/i.test(ua)
    ? 'iOS'
    : /Android/i.test(ua)
      ? 'Android'
      : /Macintosh|Mac OS X/i.test(ua)
        ? 'Mac'
        : /Windows/i.test(ua)
          ? 'Windows'
          : /Linux/i.test(ua)
            ? 'Linux'
            : ''
  const browser = /Edg\//i.test(ua)
    ? 'Edge'
    : /Chrome\//i.test(ua) && !/Chromium/i.test(ua)
      ? 'Chrome'
      : /Safari\//i.test(ua) && !/Chrome\//i.test(ua)
        ? 'Safari'
        : /Firefox\//i.test(ua)
          ? 'Firefox'
          : ''
  if (os && browser) return `${os} / ${browser}`
  if (os || browser) return os || browser
  return ua.length > 36 ? `${ua.slice(0, 36)}…` : ua
}

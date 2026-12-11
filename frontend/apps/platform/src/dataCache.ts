import { createSessionSwrCache, type SessionSwrCache } from '@trada/ui/sessionDataCache'
import type {
  AccountWithGrants,
  AppPermissionCatalogEntry,
  CurrentAccount,
  LoginRecord,
  ModuleConnectionDiagnostic,
  OrgTreeAccount,
  RoleTemplate,
  SoftwareMembersResponse,
  TrustedDevice,
} from './api'
import {
  getOrgTree,
  getPermissionCatalogs,
  getSoftwareMembers,
  getSystemConnections,
  listAccounts,
  listLoginRecords,
  listRoleTemplates,
} from './api'
import type { ModuleKey } from '@trada/shared/moduleAccess'

export const platformCurrentAccountCache: SessionSwrCache<CurrentAccount> = createSessionSwrCache({
  key: 'platform.current-account.v1',
})

export const platformTrustedDevicesCache: SessionSwrCache<TrustedDevice[]> = createSessionSwrCache({
  key: 'platform.trusted-devices.v1',
})

export const platformLoginRecordsCache: SessionSwrCache<LoginRecord[]> = createSessionSwrCache({
  key: 'platform.login-records.v1',
})

export const platformConnectionsCache: SessionSwrCache<ModuleConnectionDiagnostic[]> = createSessionSwrCache({
  key: 'platform.system-connections.v1',
})

export const platformAccountsCache: SessionSwrCache<AccountWithGrants[]> = createSessionSwrCache({
  key: 'platform.accounts.v1',
})

export const platformRoleTemplatesCache: SessionSwrCache<RoleTemplate[]> = createSessionSwrCache({
  key: 'platform.role-templates.v1',
})

export const platformPermissionCatalogsCache: SessionSwrCache<AppPermissionCatalogEntry[]> = createSessionSwrCache({
  key: 'platform.permission-catalogs.v1',
})

export const platformOrgTreeCache: SessionSwrCache<{
  accounts: OrgTreeAccount[]
  templates: RoleTemplate[]
}> = createSessionSwrCache({
  key: 'platform.org-tree.v1',
})

const softwareMembersCacheByApp = new Map<ModuleKey, SessionSwrCache<SoftwareMembersResponse>>()

export function getPlatformSoftwareMembersCache(moduleKey: ModuleKey): SessionSwrCache<SoftwareMembersResponse> {
  let cache = softwareMembersCacheByApp.get(moduleKey)
  if (!cache) {
    cache = createSessionSwrCache<SoftwareMembersResponse>({
      key: `platform.software-members.${moduleKey}.v1`,
    })
    softwareMembersCacheByApp.set(moduleKey, cache)
  }
  return cache
}

const PREFETCH_FRESH_MS = 60_000

export async function prefetchMemberDirectoryData(authUserId?: string | null): Promise<void> {
  const tasks: Promise<unknown>[] = []
  if (!platformAccountsCache.isFresh(PREFETCH_FRESH_MS, authUserId)) {
    tasks.push(
      listAccounts()
        .then((res) => platformAccountsCache.write(res.accounts, authUserId))
        .catch(() => undefined),
    )
  }
  if (!platformRoleTemplatesCache.isFresh(PREFETCH_FRESH_MS, authUserId)) {
    tasks.push(
      listRoleTemplates()
        .then((res) => platformRoleTemplatesCache.write(res.templates, authUserId))
        .catch(() => undefined),
    )
  }
  await Promise.all(tasks)
}

export async function prefetchRoleTemplatesData(authUserId?: string | null): Promise<void> {
  const tasks: Promise<unknown>[] = [prefetchMemberDirectoryData(authUserId)]
  if (!platformPermissionCatalogsCache.isFresh(PREFETCH_FRESH_MS, authUserId)) {
    tasks.push(
      getPermissionCatalogs()
        .then((res) => platformPermissionCatalogsCache.write(res.catalogs, authUserId))
        .catch(() => undefined),
    )
  }
  await Promise.all(tasks)
}

export async function prefetchOrgReportingData(authUserId?: string | null): Promise<void> {
  if (platformOrgTreeCache.isFresh(PREFETCH_FRESH_MS, authUserId)) return
  try {
    const res = await getOrgTree()
    platformOrgTreeCache.write({ accounts: res.accounts, templates: res.templates }, authUserId)
  } catch {
    // Non-blocking background warm-up.
  }
}

export async function prefetchSoftwareAccessData(
  tab: 'matrix' | ModuleKey,
  authUserId?: string | null,
): Promise<void> {
  const tasks: Promise<unknown>[] = []
  if (!platformAccountsCache.isFresh(PREFETCH_FRESH_MS, authUserId)) {
    tasks.push(
      listAccounts()
        .then((res) => platformAccountsCache.write(res.accounts, authUserId))
        .catch(() => undefined),
    )
  }
  if (!platformRoleTemplatesCache.isFresh(PREFETCH_FRESH_MS, authUserId)) {
    tasks.push(
      listRoleTemplates()
        .then((res) => platformRoleTemplatesCache.write(res.templates, authUserId))
        .catch(() => undefined),
    )
  }
  if (tab !== 'matrix') {
    const membersCache = getPlatformSoftwareMembersCache(tab)
    if (!membersCache.isFresh(PREFETCH_FRESH_MS, authUserId)) {
      tasks.push(
        getSoftwareMembers(tab, false)
          .then((res) => membersCache.write(res, authUserId))
          .catch(() => undefined),
      )
    }
  }
  await Promise.all(tasks)
}

export async function prefetchAuditDiagnosticsData(authUserId?: string | null): Promise<void> {
  const tasks: Promise<unknown>[] = []
  if (!platformLoginRecordsCache.isFresh(PREFETCH_FRESH_MS, authUserId)) {
    tasks.push(
      listLoginRecords({ actions: ['login_success', 'trusted_session_resume', 'login_failed'], limit: 100 })
        .then((res) => platformLoginRecordsCache.write(res.records, authUserId))
        .catch(() => undefined),
    )
  }
  if (!platformConnectionsCache.isFresh(PREFETCH_FRESH_MS, authUserId)) {
    tasks.push(
      getSystemConnections()
        .then((res) => platformConnectionsCache.write(res.connections, authUserId))
        .catch(() => undefined),
    )
  }
  await Promise.all(tasks)
}

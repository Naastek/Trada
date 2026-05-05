import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const gateDefinitions = [
  {
    id: 'active-module-users-have-auth-user-id',
    label: '所有活跃 FormDesk 和 Stoka 用户都有 auth_user_id',
    reason: 'requires live FormDesk SQLite and Stoka PostgreSQL audit before compatibility removal',
  },
  {
    id: 'required-mode-verified',
    label: '两个模块都已验证 PLATFORM_AUTH_MODE=required',
    reason: 'requires production or staging required-mode rollout evidence',
  },
  {
    id: 'no-shared-password-alias-dependents',
    label: '没有活跃用户依赖 shared_password_aliases',
    reason: 'requires login/audit observation proving legacy aliases are no longer used',
  },
  {
    id: 'legacy-stoka-backups-migrated',
    label: '旧 Stoka 备份文件已迁移或归档为不再支持',
    reason: 'requires backup inventory and migration/archive record',
  },
  {
    id: 'root-formdesk-api-no-observed-use',
    label: '根 /api FormDesk 兼容路由没有观测到客户端使用',
    reason: 'requires production access logs across a full release window',
  },
  {
    id: 'local-users-410-no-observed-use',
    label: 'FormDesk/Stoka /api/users* 410 路由没有观测到客户端使用',
    reason: 'requires production access logs across a full release window',
  },
  {
    id: 'formdesk-impersonation-expired',
    label: 'FormDesk impersonation legacy session 已过期或清理',
    reason: 'requires session-store audit or expiry window evidence',
  },
  {
    id: 'stoka-module-permissions-no-callers',
    label: 'Stoka module-permissions 兼容接口没有调用方',
    reason: 'requires internal API access logs proving no callers remain',
  },
  {
    id: 'browser-storage-migration-window',
    label: '浏览器存储迁移已经经历一个完整发布窗口',
    reason: 'requires release-window evidence after storage migration deployment',
  },
]

const compatibilitySurfaceChecks = [
  {
    id: 'root-formdesk-api-compat',
    label: '根 /api FormDesk 兼容代理仍保留',
    file: 'docs/ops/nginx-trada-dual-app.conf',
    patterns: ['location /api/', 'proxy_pass http://127.0.0.1:8791/api/;'],
  },
  {
    id: 'formdesk-users-410',
    label: 'FormDesk /api/users* 迁移保护仍返回 410',
    file: 'apps/formdesk/server/createApp.ts',
    patterns: ['/api/users', 'FormDesk 账号创建、密码和权限管理已迁移到 PassAuth'],
  },
  {
    id: 'stoka-users-410',
    label: 'Stoka /api/users* 迁移保护仍返回 410',
    file: 'apps/stoka/server/modules/users/userRoutes.ts',
    patterns: ['/users', 'Stoka 账号创建、密码和角色管理已迁移到 PassAuth'],
  },
  {
    id: 'formdesk-impersonation-410',
    label: 'FormDesk impersonation legacy 路径仍为拒绝路径',
    file: 'apps/formdesk/server/createApp.ts',
    patterns: ['/api/auth/impersonation', 'rejectLocalAccountManagement'],
  },
  {
    id: 'stoka-module-permissions-compat',
    label: 'Stoka module-permissions role-only 兼容接口仍保留',
    file: 'apps/stoka/server/modules/platformAdminRoutes.ts',
    patterns: ['/platform/users/:authUserId/module-permissions', 'platform_module_permissions_update'],
  },
  {
    id: 'shared-password-aliases',
    label: 'shared_password_aliases 兼容登录别名仍保留',
    file: 'apps/platform/server/db/schema.ts',
    patterns: ['shared_password_aliases'],
  },
]

async function fileContainsAll(repoRoot, relativePath, patterns) {
  const body = await readFile(path.join(repoRoot, relativePath), 'utf8')
  return patterns.every((pattern) => body.includes(pattern))
}

export async function evaluateCompatRetirementGates(options = {}) {
  const repoRoot = options.repoRoot ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
  const compatibilitySurfaces = []

  for (const check of compatibilitySurfaceChecks) {
    let present = false
    try {
      present = await fileContainsAll(repoRoot, check.file, check.patterns)
    } catch {
      present = false
    }

    compatibilitySurfaces.push({
      id: check.id,
      label: check.label,
      status: present ? 'present' : 'missing',
      file: check.file,
    })
  }

  const gates = gateDefinitions.map((gate) => ({
    ...gate,
    status: 'blocked',
  }))

  return {
    ready: false,
    checkedAt: new Date().toISOString(),
    gates,
    compatibilitySurfaces,
  }
}

function printHumanReport(report) {
  console.log(`Compatibility retirement ready: ${report.ready ? 'yes' : 'no'}`)
  console.log(`Checked at: ${report.checkedAt}`)
  console.log('\nGates:')
  for (const gate of report.gates) {
    console.log(`- [${gate.status}] ${gate.label}: ${gate.reason}`)
  }
  console.log('\nCompatibility surfaces:')
  for (const surface of report.compatibilitySurfaces) {
    console.log(`- [${surface.status}] ${surface.label} (${surface.file})`)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const report = await evaluateCompatRetirementGates()
  if (process.argv.includes('--json')) {
    console.log(JSON.stringify(report, null, 2))
  } else {
    printHumanReport(report)
  }
}

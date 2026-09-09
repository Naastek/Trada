import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const compatibilitySurfaceChecks = [
  {
    id: 'root-formdesk-api-compat',
    label: '根 /api FormDesk 兼容代理已退役',
    file: 'docs/ops/nginx-trada-dual-app.conf',
    patterns: ['location /api/', 'proxy_pass http://127.0.0.1:8791/api/;'],
  },
  {
    id: 'formdesk-users-410',
    label: 'FormDesk /api/users* 410 迁移保护已退役',
    file: 'backend/apps/formdesk/server/createApp.ts',
    patterns: ['/api/users', 'FormDesk 账号创建、密码和权限管理已迁移到 PassAuth'],
  },
  {
    id: 'stoka-users-410',
    label: 'Stoka /api/users* 410 迁移保护已退役',
    file: 'backend/apps/stoka/server/modules/users/userRoutes.ts',
    patterns: ['/users', 'Stoka 账号创建、密码和角色管理已迁移到 PassAuth'],
  },
  {
    id: 'formdesk-impersonation-410',
    label: 'FormDesk impersonation legacy 路径已退役',
    file: 'backend/apps/formdesk/server/createApp.ts',
    patterns: ['/api/auth/impersonation', 'rejectLocalAccountManagement'],
  },
  {
    id: 'stoka-module-permissions-compat',
    label: 'Stoka module-permissions role-only 兼容接口已退役',
    file: 'backend/apps/stoka/server/modules/platformAdminRoutes.ts',
    patterns: ['/platform/users/:authUserId/module-permissions', 'platform_module_permissions_update'],
  },
  {
    id: 'shared-password-aliases',
    label: 'shared_password_aliases 兼容登录别名已退役',
    file: 'backend/apps/platform/server/db/schema.ts',
    patterns: ['shared_password_aliases'],
  },
]

async function fileContainsAll(repoRoot, relativePath, patterns) {
  const body = await readFile(path.join(repoRoot, relativePath), 'utf8')
  return patterns.every((pattern) => body.includes(pattern))
}

export async function evaluateCompatRetirementGates(options = {}) {
  const repoRoot = options.repoRoot ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..')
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
      status: present ? 'present' : 'retired',
      file: check.file,
    })
  }

  return {
    ready: compatibilitySurfaces.every((surface) => surface.status === 'retired'),
    checkedAt: new Date().toISOString(),
    gates: [],
    compatibilitySurfaces,
  }
}

function printHumanReport(report) {
  console.log(`Compatibility retirement ready: ${report.ready ? 'yes' : 'no'}`)
  console.log(`Checked at: ${report.checkedAt}`)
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

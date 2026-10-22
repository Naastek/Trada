const STOKA_ROLE_LABELS: Record<string, string> = {
  admin: '管理员',
  planner: '计划员',
  sales_assistant: '销售助理',
  key_account: 'KA',
  upstream_china: '库存更新员',
  upstream_singapore: '船期计划员',
  dashboard_viewer: '总览看板',
}

export function stokaRoleLabel(role: string | undefined) {
  return role ? STOKA_ROLE_LABELS[role] ?? '角色待确认' : '角色待确认'
}

export function permissionDebugAccountLabel(account: { displayName: string; username: string }) {
  return account.displayName.trim() || account.username
}

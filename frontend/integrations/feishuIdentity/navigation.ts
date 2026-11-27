export type FeishuIntegrationSection = 'personal' | 'seal' | 'expenses'

export function feishuIntegrationHref(section: FeishuIntegrationSection = 'personal', connectionId = '', identities = false) {
  if (section === 'personal') {
    return '/trada/passauth/?view=feishu-account'
  }
  const query = new URLSearchParams({ view: 'feishu', integration: section })
  if (identities) query.set('integrationPage', 'identities')
  if (connectionId) query.set('connection', connectionId)
  return `/trada/passauth/?${query}`
}

export const FEISHU_EMBED_LEAVE_EVENT = 'trada:feishu-embed-leave'
export type FeishuEmbedLeaveRequest = CustomEvent<{ respond: (allowed: Promise<boolean>) => void }>

export function notifyFeishuIntegrationNavigation(module: 'seal' | 'expenses', connectionId: string, page: 'settings' | 'identities' = 'settings') {
  if (new URLSearchParams(window.location.search).get('integrationEmbed') !== '1' || window.parent === window) return
  window.parent.postMessage({ type: 'trada:feishu-integration-navigation', module, connectionId, page }, window.location.origin)
}

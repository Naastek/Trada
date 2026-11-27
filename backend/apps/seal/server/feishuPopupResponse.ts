import type { Response } from 'express'
import { FEISHU_SHARED_USER_ID_REQUIRED } from './httpError.js'

const script = `(() => {
  const { module, connectionId, status } = document.body.dataset;
  if (module !== 'seal' || !connectionId || !['connected', 'error'].includes(status || '')) return;
  const errorCode = status === 'error' && document.body.dataset.errorCode === '${FEISHU_SHARED_USER_ID_REQUIRED}' ? '${FEISHU_SHARED_USER_ID_REQUIRED}' : undefined;
  window.opener?.postMessage({ type: 'trada:feishu-oauth-popup', module, connectionId, status, ...(errorCode ? { errorCode } : {}) }, window.location.origin);
  window.close();
})();`

function attribute(value: string) {
  return value.replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]!)
}

export function serveFeishuPopupScript(_request: unknown, response: Response) {
  response.set('Cache-Control', 'no-store').type('application/javascript').send(script)
}

export function sendFeishuPopupResult(response: Response, connectionId: string, status: 'connected' | 'error', errorCode?: string) {
  const trustedCode = status === 'error' && errorCode === FEISHU_SHARED_USER_ID_REQUIRED ? FEISHU_SHARED_USER_ID_REQUIRED : undefined
  const notice = status === 'connected' ? '飞书授权已完成，正在返回原窗口…' : trustedCode ? '飞书身份验证未完成，请联系系统管理员检查飞书应用权限后重试。' : '飞书授权未完成，请返回原窗口重试。'
  response.set('Cache-Control', 'no-store').type('html').send(`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>飞书授权</title><body data-module="seal" data-connection-id="${attribute(connectionId)}" data-status="${status}"${trustedCode ? ` data-error-code="${trustedCode}"` : ''}><p>${notice}</p><script src="/trada/seal/api/identity-popup.js" defer></script></body></html>`)
}

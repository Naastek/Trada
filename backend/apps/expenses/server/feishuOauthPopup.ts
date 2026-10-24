import type express from 'express'

const RESULT_SCRIPT = `const result = document.body.dataset;
if (/^[a-z][a-z0-9_-]{0,63}$/.test(result.connectionId || '') && ['connected', 'error'].includes(result.status || '') && window.opener) {
  window.opener.postMessage({ type: 'trada:feishu-oauth-popup', module: 'expenses', connectionId: result.connectionId, status: result.status }, location.origin);
}
window.close();`

export function registerFeishuOauthPopupScript(app: express.Express) {
  app.get('/api/feishu/oauth/popup-result.js', (_request, response) => {
    response.set('Cache-Control', 'no-store').type('application/javascript').send(RESULT_SCRIPT)
  })
}

export function sendFeishuOauthPopup(response: express.Response, connectionId: string, success: boolean) {
  const status = success ? 'connected' : 'error'
  response.set({
    'Cache-Control': 'no-store',
    'Content-Security-Policy': "default-src 'none'; script-src 'self'; base-uri 'none'; frame-ancestors 'none'",
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
  }).type('html').send(`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>飞书授权</title><body data-connection-id="${connectionId}" data-status="${status}"><p>${success ? '飞书授权已完成，正在返回报销工作台。' : '飞书授权未完成，请返回报销工作台重试。'}</p><script src="./popup-result.js" defer></script></body></html>`)
}

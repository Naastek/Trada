import { createTradaApiProxy } from './vite.js'

createTradaApiProxy({
  application: 'platform',
  apiProxyTarget: 'http://platform.invalid',
})

createTradaApiProxy({
  application: 'future-reporting',
  apiProxyTarget: 'http://future-reporting.invalid',
  passAuthApiProxyTarget: 'http://passauth.invalid',
})

// @ts-expect-error Platform owns the PassAuth target and must not accept a second target.
createTradaApiProxy({ application: 'platform', apiProxyTarget: 'http://platform.invalid', passAuthApiProxyTarget: 'http://wrong.invalid' })

// @ts-expect-error Every non-Platform application must supply the PassAuth target explicitly.
createTradaApiProxy({ application: 'future-reporting', apiProxyTarget: 'http://future-reporting.invalid' })

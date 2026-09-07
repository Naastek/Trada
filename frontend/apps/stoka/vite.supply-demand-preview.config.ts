import config from './vite.config'

// Only the isolated in-memory preview owns these local launcher/login pages.
// The normal application proxy and production build remain in vite.config.ts.
const target = process.env.STOKA_DEV_SERVER_URL
if (process.env.NODE_ENV === 'production' || target !== 'http://127.0.0.1:3294') {
  throw new Error('Supply-demand preview requires the isolated local API on port 3294')
}

export default {
  ...config,
  server: {
    ...config.server,
    proxy: {
      ...config.server?.proxy,
      '^/trada/?(?:\\?|$)': target,
      '^/trada/(?:login|logout)(?:[/?]|$)': target,
    },
  },
}

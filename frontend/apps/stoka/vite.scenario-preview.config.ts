import { defineConfig, mergeConfig, type Plugin } from 'vite'
import appConfig from './vite.config'

// Isolated acceptance only: production builds keep using vite.config.ts.
export default defineConfig(({ command }) => {
  if (command !== 'serve' || process.env.STOKA_DEV_SERVER_URL !== 'http://127.0.0.1:3186'
    || process.env.PASSAUTH_DEV_SERVER_URL !== 'http://127.0.0.1:3186') {
    throw new Error('计划放大预览仅允许使用本地 3186 隔离演示服务')
  }
  const previewLogin: Plugin = {
    name: 'stoka-isolated-plan-preview',
    configureServer(server) {
      server.middlewares.use('/trada/login', (request, response, next) => {
        if (request.method !== 'GET') return next()
        response.setHeader('Content-Type', 'text/html; charset=utf-8')
        response.end('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Stoka 隔离示例登录</title><body style="font:16px system-ui;max-width:640px;margin:48px auto;padding:16px"><h1>Stoka 隔离示例</h1><p>当前未登录或已退出。本页仅用于本地验收，不连接真实 PassAuth。</p><p><a href="/api/scenario-demo/login">进入管理员示例</a></p><p><a href="/api/scenario-demo/login?role=reader">进入只读示例</a></p></body></html>')
      })
    },
  }
  return mergeConfig(appConfig, { plugins: [previewLogin] })
})

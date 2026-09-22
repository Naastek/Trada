import type { Server } from 'node:http'

import express from 'express'
import { terminateChineseOcrWorker } from '@trada/document-text'

import { createApp } from '../server/createApp.js'
import { EvidenceStore } from '../server/evidenceStore.js'
import { ExtractionQueue } from '../server/jobQueue.js'
import { createRepository, type SessionActor } from '../server/repository.js'

const HOST = '127.0.0.1'
const API_PORT = 8798
const PASSAUTH_FIXTURE_PORT = 5194

if (process.env.NODE_ENV !== 'test') throw new Error('ButterCheck 本地验收入口只允许在 NODE_ENV=test 运行')

const store = new EvidenceStore()
const repository = createRepository({ onRemoveTask: (taskId) => store.deleteTask(taskId) })
const queue = new ExtractionQueue(repository, store)
const actor: SessionActor = {
  authUserId: 'buttercheck-local-acceptance',
  username: 'local-checker',
  displayName: '本地核对员',
  isPlatformAdmin: false,
  sessionId: 'buttercheck-local-session',
}
let signedIn = true
let stopping = false
let apiServer: Server | undefined
let passAuthFixtureServer: Server | undefined

function listen(app: express.Express, port: number): Promise<Server> {
  return new Promise((resolve, reject) => {
    const server = app.listen(port, HOST)
    server.once('error', reject)
    server.once('listening', () => { server.off('error', reject); resolve(server) })
  })
}

function close(server: Server | undefined): Promise<void> {
  if (!server?.listening) return Promise.resolve()
  return new Promise((resolve) => server.close(() => resolve()))
}

async function stop(exitCode = 0) {
  if (stopping) return
  stopping = true
  repository.clearSession(actor)
  repository.close()
  store.clear()
  await Promise.allSettled([terminateChineseOcrWorker(), close(apiServer), close(passAuthFixtureServer)])
  process.exit(exitCode)
}

const apiHost = express()
apiHost.use((request, response, next) => {
  if (!signedIn && request.path !== '/api/health') {
    response.status(401).json({ message: '本地验收会话已退出' })
    return
  }
  next()
})
apiHost.use(createApp(repository, { store, queue, authOverride: actor }))

const passAuthFixture = express()
passAuthFixture.get('/api/auth/me', (_request, response) => {
  if (!signedIn) { response.status(401).json({ message: '已退出' }); return }
  response.json({ account: { id: actor.authUserId, username: actor.username, displayName: actor.displayName } })
})
passAuthFixture.post('/api/auth/logout', (_request, response) => {
  repository.clearSession(actor)
  signedIn = false
  response.json({ ok: true })
})

try {
  apiServer = await listen(apiHost, API_PORT)
  passAuthFixtureServer = await listen(passAuthFixture, PASSAUTH_FIXTURE_PORT)
  queue.start()
  console.log(`为了黄油！本地验收 API：http://${HOST}:${API_PORT}`)
  console.log(`PassAuth 本地模拟：http://${HOST}:${PASSAUTH_FIXTURE_PORT}`)
  console.log('此身份与 PassAuth 服务仅用于本机验收，不构成上线鉴权、模块授权或生产可用证据。')
  console.log('当前没有预置业务资料；请点击“开始核对”并手工上传测试文件。')
} catch (error) {
  console.error('为了黄油！本地验收服务启动失败，已清除临时数据并停止已启动资源。', error)
  await stop(1)
}

process.on('SIGTERM', () => { void stop() })
process.on('SIGINT', () => { void stop() })

import { Router } from 'express'
import { requireAuth } from '../auth/permissions'

const ACCOUNT_LIFECYCLE_MIGRATED_MESSAGE = 'Stoka 账号创建、密码和角色管理已迁移到 PassAuth'

export function createUserRoutes() {
  const router = Router()

  router.use('/users', requireAuth, (_request, response) => {
    response.status(410).json({ message: ACCOUNT_LIFECYCLE_MIGRATED_MESSAGE })
  })

  return router
}

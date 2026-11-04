import type multer from 'multer'
import type { requireActor, requireRuleAdministrator } from './auth.js'
import type { Repository, AuditActor } from './repository.js'
import type { makeRuleState } from './expensesRuleState.js'
import type { CreateAppOptions } from './createApp.js'

export interface ExpensesRouteContext {
  requireActor: typeof requireActor
  requireRuleAdministrator: typeof requireRuleAdministrator
  repository: Repository
  options: CreateAppOptions
  storageDir: string
  pdfFontPath: string
  now: () => Date
  batchUpload: multer.Multer
  attachmentUpload: multer.Multer
  ruleTestUpload: multer.Multer
  upload: multer.Multer
  deleteStoredBatchFiles: (paths: string[], storageDir: string) => Promise<void>
  readPdfFile: (path: string) => Promise<Buffer>
  renderPdfPreview: (path: string, pageNumber: number) => Promise<Buffer>
  readablePreviewCache: Map<string, Promise<Buffer>>
  ruleState: () => ReturnType<typeof makeRuleState>

  userCategoryFolders: () => string[]
  finalizeRuleChange: (actor: AuditActor) => { reclassified_items: ReturnType<Repository['reclassifyRuleAffectedInvoices']> }
}

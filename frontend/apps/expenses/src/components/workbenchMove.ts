import { reclassifyItem, type Batch, type BatchAttachment, type BatchItem, type Exception, type ReclassifyItemResponse } from '../api/client'

type ReclassifyRequest = (batchId: string, itemId: string, category: string) => Promise<ReclassifyItemResponse>
export type WorkbenchBatchPayload = { batch: Batch; items: BatchItem[]; attachments?: BatchAttachment[]; exceptions: Exception[] }
function errorMessage(value: unknown, fallback: string) { return value instanceof Error ? value.message : fallback }

export function movedBatchItems(items: BatchItem[], itemId: string, category: string) { return items.map((item) => item.id === itemId ? { ...item, classification_category: category, classification_status: item.classification_status === 'exception' ? 'confirmed' : item.classification_status } : item) }
export function applyReclassificationResponse(current: WorkbenchBatchPayload, response: ReclassifyItemResponse): WorkbenchBatchPayload {
  return { ...current, items: current.items.map((item) => item.id === response.item.id ? response.item : item), exceptions: response.resolvedException ? current.exceptions.filter((exception) => exception.id !== response.resolvedException?.id) : current.exceptions }
}
export async function persistBatchItemReclassification({ batchId, itemId, previousItem, category, onChange, onError, onSuccess, request = reclassifyItem }: { batchId: string; itemId: string; previousItem: Pick<BatchItem, 'classification_category' | 'classification_status'>; category: string; onChange: (update: (items: BatchItem[]) => BatchItem[]) => void; onError: (message: string) => void; onSuccess?: (response: ReclassifyItemResponse) => void; request?: ReclassifyRequest }) {
  onChange((items) => movedBatchItems(items, itemId, category))
  try { const response = await request(batchId, itemId, category); onSuccess?.(response); return true }
  catch (cause) { onChange((items) => items.map((item) => item.id === itemId && item.classification_category === category ? { ...item, classification_category: previousItem.classification_category, classification_status: previousItem.classification_status } : item)); onError(errorMessage(cause, '调整分类失败')); return false }
}

import { isRuleWritePartialFailure, moveItemType, type ItemType } from '../api/client'

type MoveRequest = (key: string, defaultCategory: string) => Promise<unknown>
function errorMessage(value: unknown, fallback: string) { return value instanceof Error ? value.message : fallback }

export function movedItemTypes(itemTypes: ItemType[], key: string, defaultCategory: string) { return itemTypes.map((itemType) => itemType.key === key ? { ...itemType, default_category: defaultCategory } : itemType) }
export async function persistItemTypeMove({ key, previousDefaultCategory, defaultCategory, onChange, onError, onSuccess, request = moveItemType }: { key: string; previousDefaultCategory: string; defaultCategory: string; onChange: (update: (itemTypes: ItemType[]) => ItemType[]) => void; onError: (message: string) => void; onSuccess?: () => Promise<void>; request?: MoveRequest }) {
  onChange((itemTypes) => movedItemTypes(itemTypes, key, defaultCategory))
  try { await request(key, defaultCategory) }
  catch (cause) {
    if (isRuleWritePartialFailure(cause)) {
      try { await onSuccess?.() } catch (refreshCause) { onError(errorMessage(refreshCause, '刷新开票项目失败')); return true }
      onError(errorMessage(cause, '规则已保存，但自动重算尚未完成'))
      return true
    }
    onChange((itemTypes) => itemTypes.map((itemType) => itemType.key === key && itemType.default_category === defaultCategory ? { ...itemType, default_category: previousDefaultCategory } : itemType)); onError(errorMessage(cause, '移动默认分类失败')); return false
  }
  try { await onSuccess?.() }
  catch (cause) { onError(errorMessage(cause, '刷新开票项目失败')) }
  return true
}

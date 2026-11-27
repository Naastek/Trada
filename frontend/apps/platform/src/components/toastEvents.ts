import { createToastDispatcher, type ToastEventDetail, type ToastItem, type ToastTone } from '@trada/ui/toast'

export type { ToastEventDetail, ToastItem, ToastTone }

export const PASSAUTH_TOAST_EVENT = 'passauth:toast'

function messageTone(value: string): ToastTone {
  if (/(失败|错误|不足|请选择|请先|必填|不能|无法|不属于|暂不可用|未配置|不能为空)/.test(value)) return 'error'
  if (/(成功|已|完成|保存|创建|开通|同步|更新|新增|导入|确认|满足)/.test(value)) return 'success'
  return 'info'
}

export const dispatchToast = createToastDispatcher(PASSAUTH_TOAST_EVENT, messageTone)
export const emitPassAuthToast = dispatchToast

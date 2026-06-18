export type ToastTone = 'info' | 'success' | 'error'
export type ToastItem = { id: string; message: string; tone?: ToastTone }
export type ToastEventDetail = { message: string; tone?: ToastTone }

export const PASSAUTH_TOAST_EVENT = 'passauth:toast'

function messageTone(value: string): ToastTone {
  if (/(失败|错误|不足|请选择|请先|必填|不能|无法|不属于|暂不可用|未配置|不能为空)/.test(value)) return 'error'
  if (/(成功|已|完成|保存|创建|开通|同步|更新|新增|导入|确认|满足)/.test(value)) return 'success'
  return 'info'
}

export function dispatchToast(message: string, tone?: ToastTone) {
  if (typeof window === 'undefined' || !message) return
  window.dispatchEvent(new CustomEvent<ToastEventDetail>(PASSAUTH_TOAST_EVENT, { detail: { message, tone: tone ?? messageTone(message) } }))
}

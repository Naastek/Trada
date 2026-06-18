import { useEffect } from 'react'
import type { ToastItem } from './Toast'
import { dispatchToast } from './toastEvents'

function messageTone(value: string): ToastItem['tone'] {
  if (/(失败|错误|不足|请选择|请先|必填|不能|无法|不属于|没有可用|不能为空)/.test(value)) return 'error'
  if (/(成功|已|同步|保存|删除|更新|新增|导入|确认|满足)/.test(value)) return 'success'
  return 'info'
}

export function Message({ value }: { value: string }) {
  useEffect(() => {
    if (!value) return
    dispatchToast(value, messageTone(value))
  }, [value])

  if (!value) return null
  return null
}

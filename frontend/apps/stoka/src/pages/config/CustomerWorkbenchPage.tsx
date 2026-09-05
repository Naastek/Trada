import { AppData } from '../../types'
import { CustomerCenterPage } from './CustomerCenterPage'

export function CustomerWorkbenchPage({ data, reload, canManage = true }: { data: AppData; reload: () => Promise<void>; canManage?: boolean }) {
  return <CustomerCenterPage canManage={canManage} data={data} reload={reload} title="客户管理" />
}

import { AppData } from '../../types'
import { CustomerCenterPage } from './CustomerCenterPage'

export function CustomerWorkbenchPage({ data, reload }: { data: AppData; reload: () => Promise<void> }) {
  return <CustomerCenterPage data={data} reload={reload} title="客户工作台" />
}

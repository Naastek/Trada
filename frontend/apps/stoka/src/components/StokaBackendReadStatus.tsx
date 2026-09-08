import { useSyncExternalStore } from 'react'
import { dataReadActivity } from '../api/dataReadActivity'
import { DataSyncStatus } from './DataSyncStatus'

export function StokaBackendReadStatus() {
  const status = useSyncExternalStore(dataReadActivity.subscribe, dataReadActivity.getSnapshot)
  return <DataSyncStatus {...status} description={`后端数据：Stoka 最近一批成功读取的时间（北京时间），不代表所有页面均已更新。${status.error}`} />
}

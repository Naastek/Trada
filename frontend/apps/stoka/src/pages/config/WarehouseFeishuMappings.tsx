import { useEffect, useState } from 'react'
import { ErrorState, LoadingState } from '@trada/ui/states'
import { Button, ChoiceSelectControl, Panel, Stack } from '../../components/Primitives'
import { requestJson, putJson } from '../../api/client'
import { dispatchToast } from '../../components/toastEvents'

type Mapping = { active: boolean; revision: string; selected: string[]; options: Array<{ value: string; warehouseId: string | null; present: boolean }> }
const sources = { inventory: '库存与船期仓库', plans: '计划仓库', orders: '订单仓库' } as const

function MappingField({ warehouseId, source }: { warehouseId: string; source: keyof typeof sources }) {
  const [mapping, setMapping] = useState<Mapping | null>(null)
  const [selected, setSelected] = useState<string[]>([])
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [refresh, setRefresh] = useState(0)
  const path = `/api/warehouses/${encodeURIComponent(warehouseId)}/feishu-mappings/${source}`
  useEffect(() => {
    const controller = new AbortController()
    setLoading(true); setError(''); setMapping(null)
    void requestJson<Mapping>(path, { signal: controller.signal }).then(value => {
      if (controller.signal.aborted) return
      setMapping(value); setSelected(value.selected)
    }).catch(reason => {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : '读取飞书仓库失败')
    }).finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [path, refresh])
  async function save() {
    if (!mapping || saving) return
    setSaving(true); setError('')
    try {
      await putJson(path, { revision: mapping.revision, selected })
      dispatchToast(`${sources[source]}匹配已保存`, 'success')
      setRefresh(value => value + 1)
    } catch (reason) { setError(reason instanceof Error ? reason.message : '保存飞书匹配失败') }
    finally { setSaving(false) }
  }
  return <Stack>
    {loading ? <LoadingState message={`正在读取${sources[source]}`} /> : null}
    {error ? <ErrorState message={error} /> : null}
    {mapping ? <div className="field"><span>{sources[source]}</span><ChoiceSelectControl label={sources[source]} ariaLabel={sources[source]} selectedValues={selected} onSelectedValuesChange={setSelected} allowMultiSelect defaultMultiSelect options={mapping.options.map(option => ({ value: option.value, label: `${option.value}${!option.present ? '（来源已移除）' : option.warehouseId && option.warehouseId !== warehouseId ? '（已匹配其他仓库）' : ''}`, disabled: Boolean((option.warehouseId && option.warehouseId !== warehouseId) || (!mapping.active && option.warehouseId !== warehouseId)) }))} disabled={saving || loading} allLabel="未匹配" /></div> : null}
    <div className="toolbar"><Button disabled={loading || saving} onClick={() => setRefresh(value => value + 1)}>刷新{sources[source]}</Button>{mapping ? <Button disabled={loading || saving || JSON.stringify(selected) === JSON.stringify(mapping.selected)} loading={saving} onClick={() => void save()}>保存{sources[source]}匹配</Button> : null}</div>
  </Stack>
}

export function WarehouseFeishuMappings({ warehouseId }: { warehouseId: string }) {
  return <Panel title="飞书仓库匹配"><Stack>{(Object.keys(sources) as Array<keyof typeof sources>).map(source => <MappingField key={`${warehouseId}:${source}`} warehouseId={warehouseId} source={source} />)}</Stack></Panel>
}

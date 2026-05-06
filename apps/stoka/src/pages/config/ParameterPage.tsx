import { useEffect, useMemo, useState } from 'react'
import { AppData } from '../../types'
import { patchJson } from '../../api/client'
import { parameterLabel, valueText } from '../../utils/format'
import { Page, Panel, DataTable, Message } from '../../components/Primitives'
export function ParameterPage({
  data,
  reload,
}: {
  data: AppData
  reload: () => Promise<void>
}) {
  const [values, setValues] = useState<Record<string, string>>({})
  const [message, setMessage] = useState('')

  useEffect(() => {
    setValues(Object.fromEntries(data.parameters.map((row) => [row.key, valueText(row.value_json)])))
  }, [data.parameters])

  async function save(key: string) {
    setMessage('')
    try {
      const raw = values[key]
      const parsed = raw === 'true' ? true : raw === 'false' ? false : Number.isNaN(Number(raw)) ? raw : Number(raw)
      await patchJson(`/api/parameters/${key}`, { value: parsed })
      await reload()
      setMessage(`${key} 已更新`)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '保存失败')
    }
  }

  const groupedParameters = useMemo(
    () => Array.from(new Map(data.parameters.map((row) => [row.category, data.parameters.filter((item) => item.category === row.category)]))),
    [data.parameters],
  )

  return (
    <Page eyebrow="PARAMETER" title="参数管理">
      <div className="stack">
        <Message value={message} />
        {groupedParameters.map(([category, rows]) => (
          <Panel
            key={category}
            title={`${category} 参数`}
            hint={category === 'alert' ? 'P0/P1/P2 提前天数控制缺口等级；runway 阈值控制库存见底预警' : undefined}
          >
            <DataTable
              rows={rows as unknown as Record<string, unknown>[]}
              columns={[
                { key: 'label', title: '参数', render: (row) => parameterLabel(row) },
                {
                  key: 'value',
                  title: '值',
                  render: (row) => (
                    <input
                      className="table-input"
                      value={values[String(row.key)] ?? ''}
                      onChange={(event) => setValues((prev) => ({ ...prev, [String(row.key)]: event.target.value }))}
                    />
                  ),
                },
                { key: 'action', title: '操作', render: (row) => <button className="text-action" onClick={() => void save(String(row.key))}>保存</button> },
              ]}
            />
          </Panel>
        ))}
      </div>
    </Page>
  )
}

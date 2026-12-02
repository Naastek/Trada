import { DataTable, type DataTableColumn } from '@trada/ui/table'
import { useEffect, useRef, useState } from 'react'
import { Button } from '@trada/ui/controls'
import { CheckboxField } from '@trada/ui/form'
import { Checkbox } from '@trada/ui/checkbox'
import { EmptyState, ErrorState, LoadingState } from '@trada/ui/states'
import { requestErrorMessage, requestJson } from '../api/client'
import { isPreferenceVisible, parseHiddenKeys, type HiddenKeys, type PreferenceResource } from './masterDataPreferences'
import type { PreferenceOption } from './preferenceOptions'
import './AdminPreferencePanel.css'

type PreferenceUser = { id: string; name: string; username: string }
type UserPreferences = { user: PreferenceUser; hiddenKeys: HiddenKeys; options: Record<PreferenceResource, PreferenceOption[]> }

export function AdminPreferencePanel({ resource, onSaved }: { resource: PreferenceResource; onSaved: () => void }) {
  const [rows, setRows] = useState<UserPreferences[]>([])
  const [selectedUsers, setSelectedUsers] = useState<string[]>([])
  const [selectedKeys, setSelectedKeys] = useState<string[]>([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)
  const busy = useRef(false)
  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    setError('')
    void requestJson<{ users: PreferenceUser[] }>('/api/master-data-preferences/users', { signal: controller.signal })
      .then(async ({ users }) => Promise.all(users.map(async user => {
        const payload = await requestJson<{ hiddenKeys: HiddenKeys; options: UserPreferences['options'] }>(
          `/api/master-data-preferences/users/${encodeURIComponent(user.id)}`, { signal: controller.signal })
        return { user, hiddenKeys: parseHiddenKeys(payload), options: payload.options }
      })))
      .then(data => { if (!controller.signal.aborted) setRows(data) })
      .catch(cause => { if (!controller.signal.aborted) setError(requestErrorMessage(cause, '用户选择加载失败，请重试。')) })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [revision])

  const options = new Map<string, PreferenceOption>()
  for (const row of rows) for (const option of row.options[resource]) options.set(option.keys[0], option)
  const selectedRows = rows.filter(row => selectedUsers.includes(row.user.id))
  const commonOptions = [...options.values()].filter(option => selectedRows.length > 0 && selectedRows.every(row =>
    row.options[resource].some(candidate => candidate.keys[0] === option.keys[0])))
  const validKeys = new Set(commonOptions.map(option => option.keys[0]))
  const batchOptions = commonOptions.filter(option => selectedKeys.includes(option.keys[0]))
  function toggleUser(id: string, selected: boolean) {
    setSelectedUsers(current => selected ? [...current, id] : current.filter(item => item !== id))
    setSelectedKeys([])
  }
  async function save(userIds: string[], keys: string[], visible: boolean) {
    if (busy.current) return
    busy.current = true
    setSaving(true)
    setError('')
    try {
      await requestJson('/api/master-data-preferences/batch', {
        method: 'PUT', body: JSON.stringify({ userIds, resource, keys: [...new Set(keys)], visible }),
      })
      setSelectedKeys([])
      setRevision(current => current + 1)
      onSaved()
    } catch (cause) { setError(requestErrorMessage(cause, '用户选择保存失败，请重试。')) }
    finally { busy.current = false; setSaving(false) }
  }

  const adminPreferenceColumns: DataTableColumn<PreferenceOption>[] = [
    {
      key: 'resource',
      title: '资料',
      width: 'wide-content',
      render: (option) => (
        <CheckboxField
          label={option.label}
          checked={selectedKeys.includes(option.keys[0])}
          disabled={saving || !validKeys.has(option.keys[0])}
          onCheckedChange={(checked) =>
            setSelectedKeys((current) =>
              checked ? [...current, option.keys[0]] : current.filter((key) => key !== option.keys[0]),
            )
          }
        />
      ),
    },
    ...rows.map<DataTableColumn<PreferenceOption>>((row) => ({
      key: row.user.id,
      title: row.user.name || row.user.username,
      titleContent: (
        <CheckboxField
          label={row.user.name || row.user.username}
          checked={selectedUsers.includes(row.user.id)}
          disabled={saving}
          onCheckedChange={(checked) => toggleUser(row.user.id, checked)}
        />
      ),
      width: 'content',
      render: (option) => {
        const ownOption = row.options[resource].find((candidate) => candidate.keys[0] === option.keys[0])
        return ownOption ? (
          <Checkbox
            ariaLabel={`${row.user.name || row.user.username}，${option.label}`}
            checked={isPreferenceVisible(row.hiddenKeys, resource, ownOption.keys)}
            disabled={saving || Boolean(error)}
            onCheckedChange={(checked) => void save([row.user.id], ownOption.keys, checked)}
          />
        ) : (
          '无访问权限'
        )
      },
    })),
  ]
  if (loading) return <LoadingState message="正在加载用户选择…" />
  return <div className="master-data-admin-preferences">
    {error ? <ErrorState message={error} action={<Button onClick={() => setRevision(value => value + 1)}>重新加载</Button>} /> : null}
    {rows.length === 0 ? <EmptyState title={null} message="暂无可管理的用户。" /> : <>
      <div className="form-actions">
        <Button disabled={saving} onClick={() => { setSelectedUsers(rows.map(row => row.user.id)); setSelectedKeys([]) }}>全选用户</Button>
        <Button disabled={saving} onClick={() => { setSelectedUsers([]); setSelectedKeys([]) }}>清除选择</Button>
        <Button disabled={saving || batchOptions.length === 0 || Boolean(error)} onClick={() => void save(selectedUsers, batchOptions.flatMap(option => option.keys), true)}>批量显示</Button>
        <Button disabled={saving || batchOptions.length === 0 || Boolean(error)} onClick={() => void save(selectedUsers, batchOptions.flatMap(option => option.keys), false)}>批量隐藏</Button>
      </div>
      <DataTable<PreferenceOption>
        ariaLabel="全员资料可见性设置"
        rows={[...options.values()]}
        rowKey={(option) => option.keys[0]}
        columns={adminPreferenceColumns}
        stickyFirstColumn
        tableId="formdesk.admin_visibility_preferences"
        viewMode="compact"
        viewProtection={{ inlineEditing: true }}
      />
    </>}
  </div>
}

import { ScrollArea } from '@trada/ui/scrollArea'
import { useState } from 'react'
import { Button } from '@trada/ui/controls'
import { CheckboxField, Field, SelectField } from '@trada/ui/form'
import { HelpTip, Modal, ModalActions } from '@trada/ui/surfaces'
import { EmptyState, ErrorState, LoadingState } from '@trada/ui/states'
import { isPreferenceVisible, useMasterDataPreferences, type PreferenceResource } from './masterDataPreferences'

import type { PreferenceOption } from './preferenceOptions'
import { settingsPanelLabels } from '../workspaceModel'
import { AdminPreferencePanel } from './AdminPreferencePanel'
export function MasterDataPreferenceControls({ resource: fixedResource, options: fixedOptions, allOptions }: { resource?: PreferenceResource; options?: PreferenceOption[]; allOptions?: Record<PreferenceResource, PreferenceOption[]> }) {
  const [selectedResource, setSelectedResource] = useState<PreferenceResource>('customers')
  const resource = fixedResource ?? (allOptions ? selectedResource : undefined)
  const options = fixedOptions ?? (resource ? allOptions?.[resource] : undefined)
  const preferences = useMasterDataPreferences()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [manageUsers, setManageUsers] = useState(false)
  const filteredOptions = (options ?? []).filter(option => option.label.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
  return <>
    <div className="form-actions">
      {resource ? <Button onClick={() => setOpen(true)}>显示偏好</Button> : null}
      <CheckboxField label="显示全部资料" checked={preferences.showAll} onCheckedChange={preferences.setShowAll} />
      <HelpTip label="显示偏好说明" content="显示偏好仅影响自己的资料列表和制单选项。当前单据已选资料会保留显示；勾选资料即可调整显示范围。" />
      {preferences.loading ? <LoadingState variant="inline" message="正在加载显示偏好…" /> : null}
      {preferences.error && !open ? <ErrorState message={preferences.error} action={<Button onClick={preferences.reload}>重试</Button>} /> : null}
    </div>
    <Modal className={manageUsers ? 'formdesk-user-preferences-modal' : undefined} open={open} title="显示偏好" onClose={() => { if (!preferences.saving) setOpen(false) }}>
      {preferences.canManage ? <div className="form-actions"><Button onClick={() => setManageUsers(value => !value)}>{manageUsers ? '查看我的选择' : '管理用户选择'}</Button></div> : null}
      {preferences.loading && !manageUsers ? <LoadingState message="正在加载显示偏好…" /> : <>
        {preferences.error ? <ErrorState message={preferences.error} action={<Button onClick={preferences.reload}>重新加载</Button>} /> : null}
        {allOptions ? <SelectField showEmptyOption={false} label="资料类型" ariaLabel="资料类型" value={selectedResource}
          options={Object.keys(allOptions).map(key => ({ value: key, label: settingsPanelLabels[key as PreferenceResource] }))}
          sortOptions={false} onChange={value => { setSelectedResource(value as PreferenceResource); setQuery('') }} /> : null}
        {manageUsers && resource ? <AdminPreferencePanel key={resource} resource={resource} onSaved={preferences.reload} /> : <>
        <Button disabled={!resource || preferences.saving || preferences.readOnly} onClick={() => { if (resource) void preferences.setVisible(resource, preferences.hiddenKeys[resource], true) }}>恢复该类型全部显示</Button>
        <Field label="搜索资料" value={query} onChange={setQuery} />
        <ScrollArea className="master-data-preferences-list-scroll-area" viewportClassName="master-data-preferences-list" >
          {filteredOptions.length === 0 ? <EmptyState title={null} message="暂无可选资料。" /> : null}
          {filteredOptions.map(option =>
            <CheckboxField key={option.keys[0]} label={option.label}
              checked={resource ? isPreferenceVisible(preferences.hiddenKeys, resource, option.keys) : true}
              disabled={preferences.saving || Boolean(preferences.error) || preferences.readOnly}
              onCheckedChange={visible => { if (resource) void preferences.setVisible(resource, option.keys, visible) }} />)}
        </ScrollArea>
        </>}
      </>}
      <ModalActions><Button disabled={preferences.saving} onClick={() => setOpen(false)}>完成</Button></ModalActions>
    </Modal>
  </>
}

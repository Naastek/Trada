import { Page } from '../../components/Primitives'
import type { AppData, User } from '../../types'
import { CustomerWorkspacePreferences, type CustomerWorkspacePreferenceResponse } from './CustomerWorkspacePreferences'
import './systemSettings.css'

export function PreferencesPage({
  data,
  user,
  onUserPreferencesChange,
}: {
  data: AppData
  user: User
  onUserPreferencesChange: (preferences: CustomerWorkspacePreferenceResponse) => void
}) {
  return (
    <Page title="偏好设置">
      <div className="stoka-settings-preferences">
        <div className="settings-section settings-section--customer">
          <CustomerWorkspacePreferences
            data={data}
            user={user}
            onUserPreferencesChange={onUserPreferencesChange}
          />
        </div>
      </div>
    </Page>
  )
}

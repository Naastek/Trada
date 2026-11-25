import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useConfirmDialog } from '@trada/ui/surfaces'
import type { ToastTone } from '@trada/ui/toast'
import { getSigningPresetDefaultLayers } from '../../../shared/signingLayers'
import type {
  BootstrapPayload,
  SignatureLayer,
  SigningPresetInput,
  SigningPresetKind,
  SigningPresetRecord,
  UserRecord,
} from '../../../shared/types'
import { requestErrorMessage, requestJson } from '../../api/client'
import { useMasterDataPreferences } from '../../components/masterDataPreferences'
import { optimizeSigningImageDataUrl, readOptimizedSigningImage } from '../../signingImage'
import { isSigningPresetVisibleForUser, signingKindLabel, type DocumentSide, type SettingsPanel } from '../../workspaceModel'
import { canManageSigningPreset, canWriteSigningPresetsForUser } from './settingsPermissions'
import { type SettingsTableSort } from './settingsTableControls'
import {
  createBlankSigningPreviewDraft,
  createEmptySigningPresetForm,
  createSigningPresetPreviewLayers,
  signingPresetOwnerLabel,
} from './signingPresetPreviewModel'

function signingPresetDefaultScopeMatches(preset: SigningPresetRecord, saved: SigningPresetRecord): boolean {
  if (preset.kind !== saved.kind) return false
  if (saved.kind === 'signature') return (preset.userId ?? '') === (saved.userId ?? '')
  return (preset.serviceCompanyId ?? '') === (saved.serviceCompanyId ?? '')
}

export function useSettingsWorkspace({
  activePanel,
  bootstrap,
  onBootstrapChange,
  onToast,
}: {
  activePanel: SettingsPanel
  bootstrap: BootstrapPayload
  onBootstrapChange: (bootstrap: BootstrapPayload) => void
  onToast: (text: string, tone?: ToastTone) => void
}) {
  const { confirm, confirmDialog } = useConfirmDialog()
  const preferences = useMasterDataPreferences()
  const previewReadOnly = Boolean(preferences.readOnly)

  const [signingPresetForm, setSigningPresetForm] = useState<SigningPresetInput>(() =>
    createEmptySigningPresetForm('signature', bootstrap.currentUser),
  )
  const [signingFile, setSigningFile] = useState<File | null>(null)
  const [signingEditorOpen, setSigningEditorOpen] = useState(false)
  const [signingUsers, setSigningUsers] = useState<UserRecord[]>([bootstrap.currentUser])
  const [signingQuery, setSigningQuery] = useState('')
  const [signingSort, setSigningSort] = useState<SettingsTableSort | null>(null)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [signingPreviewSelection, setSigningPreviewSelection] = useState<{ side: DocumentSide; id: string } | null>({
    side: 'pickup',
    id: 'signing-default-preview-pickup',
  })
  const signingEditorRef = useRef<HTMLElement>(null)

  const canWriteSigningPresets = canWriteSigningPresetsForUser(bootstrap.currentUser)
  const isEditingCurrentPanel = Boolean(editingId)

  const visibleSigningPresets = useMemo(
    () => bootstrap.signingPresets.filter((preset) => isSigningPresetVisibleForUser(preset, bootstrap.currentUser)),
    [bootstrap.currentUser, bootstrap.signingPresets],
  )

  const signingOwnerOptions = useMemo(() => {
    const users = signingUsers.some((user) => user.id === bootstrap.currentUser.id)
      ? signingUsers
      : [bootstrap.currentUser, ...signingUsers]
    return users
  }, [bootstrap.currentUser, signingUsers])

  const signingPresetDefaultLayers = useMemo(
    () => signingPresetForm.defaultLayers ?? getSigningPresetDefaultLayers(signingPresetForm),
    [signingPresetForm],
  )

  const signingPresetPreviewDraft = useMemo(
    () => createBlankSigningPreviewDraft(createSigningPresetPreviewLayers(signingPresetForm)),
    [signingPresetForm],
  )

  const resetForms = useCallback(() => {
    setSigningPresetForm(createEmptySigningPresetForm('signature', bootstrap.currentUser))
    setSigningFile(null)
    setSigningEditorOpen(false)
    setSigningPreviewSelection({ side: 'pickup', id: 'signing-default-preview-pickup' })
    setEditingId(null)
  }, [bootstrap.currentUser])

  useEffect(() => {
    if (signingEditorOpen) signingEditorRef.current?.scrollIntoView?.({ block: 'start', behavior: 'smooth' })
  }, [signingEditorOpen])

  useEffect(() => {
    setSigningUsers([bootstrap.currentUser])
  }, [activePanel, bootstrap.currentUser])

  function toggleSigningSort(column: string) {
    setSigningSort((current) =>
      current?.column === column
        ? { column, direction: current.direction === 'ascending' ? 'descending' : 'ascending' }
        : { column, direction: 'ascending' },
    )
  }

  function signingPresetSearchText(record: SigningPresetRecord): string {
    const serviceCompany = bootstrap.masterData.serviceCompanies.find((company) => company.id === record.serviceCompanyId)
    return [
      record.name,
      signingKindLabel(record.kind),
      signingPresetOwnerLabel(record, signingUsers, bootstrap.currentUser),
      serviceCompany?.shortName ?? '',
      serviceCompany?.name ?? '',
    ]
      .filter(Boolean)
      .join(' ')
  }

  function signingPresetSortValue(record: SigningPresetRecord, column: string): string {
    if (column === 'name') return record.name
    return record.name
  }

  async function readSigningFile(file: File | null) {
    if (!file || previewReadOnly) return
    setSigningFile(file)
    try {
      const imageData = await readOptimizedSigningImage(file, signingPresetForm.kind)
      setSigningPresetForm((current) => ({
        ...current,
        imageData,
        name: current.name.trim() || file.name.replace(/\.[^.]+$/, ''),
      }))
    } catch (error) {
      onToast(requestErrorMessage(error, '签章图片读取失败。'), 'error')
    }
  }

  function editSigningPreset(record: SigningPresetRecord) {
    if (previewReadOnly || !canManageSigningPreset(record, bootstrap.currentUser)) return
    setEditingId(record.id)
    setSigningPresetForm({
      name: record.name,
      kind: record.kind as SigningPresetKind,
      imageData: record.imageData,
      isDefault: record.isDefault,
      userId: record.userId ?? '',
      serviceCompanyId: record.serviceCompanyId ?? '',
      documentSides: record.documentSides ?? ['pickup', 'delivery'],
      defaultLayers: getSigningPresetDefaultLayers(record),
    })
    setSigningFile(null)
    setSigningEditorOpen(true)
    setSigningPreviewSelection({ side: 'pickup', id: 'signing-default-preview-pickup' })
  }

  function updateSigningPresetDefaultFromPreview(
    side: DocumentSide,
    _id: string,
    patch: Partial<Pick<SignatureLayer, 'x' | 'y' | 'width' | 'height' | 'rotation'>>,
  ) {
    if (previewReadOnly) return
    setSigningPresetForm((current) => {
      const defaultLayers = current.defaultLayers ?? getSigningPresetDefaultLayers(current)
      return {
        ...current,
        defaultLayers: {
          ...defaultLayers,
          [side]: {
            ...defaultLayers[side],
            ...patch,
          },
        },
      }
    })
  }

  async function saveSigningPreset() {
    if (previewReadOnly || !canWriteSigningPresets) return

    try {
      const payload: SigningPresetInput = {
        ...signingPresetForm,
        imageData: await optimizeSigningImageDataUrl(signingPresetForm.imageData, signingPresetForm.kind),
        userId: signingPresetForm.kind === 'signature' ? signingPresetForm.userId || bootstrap.currentUser.id : '',
        serviceCompanyId: signingPresetForm.kind === 'stamp' ? signingPresetForm.serviceCompanyId ?? '' : '',
        documentSides: signingPresetForm.kind === 'stamp' ? ['pickup', 'delivery'] : signingPresetForm.documentSides,
      }
      const saved = await requestJson<SigningPresetRecord>(
        editingId ? `/api/signing-presets/${editingId}` : '/api/signing-presets',
        {
          method: editingId ? 'PUT' : 'POST',
          body: JSON.stringify(payload),
        },
      )

      onBootstrapChange({
        ...bootstrap,
        signingPresets: (
          editingId
            ? bootstrap.signingPresets.map((preset) => (preset.id === saved.id ? saved : preset))
            : [...bootstrap.signingPresets, saved]
        ).map((preset) =>
          saved.isDefault && signingPresetDefaultScopeMatches(preset, saved)
            ? { ...preset, isDefault: preset.id === saved.id }
            : preset,
        ),
      })
      resetForms()
      onToast('签章素材已保存。', 'success')
    } catch (error) {
      onToast(requestErrorMessage(error, '签章素材保存失败。'), 'error')
    }
  }

  async function setDefaultSigningPreset(preset: SigningPresetRecord) {
    if (previewReadOnly || !canManageSigningPreset(preset, bootstrap.currentUser)) return

    try {
      const saved = await requestJson<SigningPresetRecord>(`/api/signing-presets/${preset.id}`, {
        method: 'PUT',
        body: JSON.stringify({ ...preset, isDefault: true }),
      })

      onBootstrapChange({
        ...bootstrap,
        signingPresets: bootstrap.signingPresets.map((current) =>
          signingPresetDefaultScopeMatches(current, saved) ? { ...current, isDefault: current.id === saved.id } : current,
        ),
      })
      onToast('默认签章已更新。', 'success')
    } catch (error) {
      onToast(requestErrorMessage(error, '默认签章更新失败。'), 'error')
    }
  }

  async function deleteSigningPreset(id: string, name: string) {
    const preset = bootstrap.signingPresets.find((item) => item.id === id)
    if (previewReadOnly || !preset || !canManageSigningPreset(preset, bootstrap.currentUser)) return

    const confirmed = await confirm({
      title: '确认删除签章素材',
      message: `确定删除 ${name}？`,
      confirmLabel: '删除',
    })

    if (!confirmed) return

    try {
      await requestJson<void>(`/api/signing-presets/${id}`, { method: 'DELETE' })
      onBootstrapChange({
        ...bootstrap,
        signingPresets: bootstrap.signingPresets.filter((item) => item.id !== id),
      })
      onToast('签章素材已删除。', 'success')
    } catch (error) {
      onToast(requestErrorMessage(error, '签章素材删除失败。'), 'error')
    }
  }

  return {
    visibleSigningPresets,
    signingQuery,
    signingSort,
    signingPresetSearchText,
    signingPresetSortValue,
    signingUsers,
    previewReadOnly,
    editSigningPreset,
    setDefaultSigningPreset,
    deleteSigningPreset,
    isEditingCurrentPanel,
    setSigningQuery,
    setSigningSort,
    toggleSigningSort,
    canWriteSigningPresets,
    signingEditorOpen,
    resetForms,
    setSigningEditorOpen,
    signingEditorRef,
    signingPresetForm,
    setSigningPresetForm,
    signingOwnerOptions,
    signingFile,
    readSigningFile,
    signingPresetPreviewDraft,
    signingPreviewSelection,
    updateSigningPresetDefaultFromPreview,
    setSigningPreviewSelection,
    signingPresetDefaultLayers,
    saveSigningPreset,
    confirmDialog,
  }
}

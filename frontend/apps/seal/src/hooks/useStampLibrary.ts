import { useCallback, useEffect, type Dispatch, type SetStateAction } from 'react'
import { useConfirmDialog } from '@trada/ui/surfaces'
import type { SealAssetFolder, SealAssetVersion } from '../../shared/types'
import { createAssetFolder, deleteAsset, replaceAssetImage, requestErrorMessage, updateAsset, updateAssetFolder, uploadAsset, type BootstrapPayload } from '../api/client'
import { canManageAsset, hasSealPermission, imageFileFromClipboardData } from '../appHelpers'

type StampLibraryOptions = {
  ALL_STAMP_FOLDER_ID: string
  UNFILED_STAMP_FOLDER_ID: string
  activeView: string
  assetFolders: SealAssetFolder[]
  bootstrap: BootstrapPayload | null
  confirm: ReturnType<typeof useConfirmDialog>['confirm']
  editingAssetFolderId: string
  editingAssetName: string
  editingFolderId: string
  isSaving: boolean
  newFolderName: string
  newStampDefaultRotation: number
  newStampFile: File | null
  newStampFolderId: string
  newStampName: string
  replaceAsset: (record: SealAssetVersion) => void
  replaceAssetVersion: (previousAssetVersionId: string, record: SealAssetVersion) => void
  selectedAssetId: string
  selectedLibraryAsset: SealAssetVersion | null
  selectedStampFolderId: string
  setAssetDialog: Dispatch<SetStateAction<'folder' | 'image' | 'stamp' | ''>>
  setBootstrap: Dispatch<SetStateAction<BootstrapPayload | null>>
  setEditingAssetFolderId: Dispatch<SetStateAction<string>>
  setEditingAssetId: Dispatch<SetStateAction<string>>
  setEditingAssetName: Dispatch<SetStateAction<string>>
  setEditingFolderId: Dispatch<SetStateAction<string>>
  setEditingImageAssetId: Dispatch<SetStateAction<string>>
  setError: Dispatch<SetStateAction<string>>
  setIsSaving: Dispatch<SetStateAction<boolean>>
  setNewFolderName: Dispatch<SetStateAction<string>>
  setNewStampDefaultRotation: Dispatch<SetStateAction<number>>
  setNewStampFile: Dispatch<SetStateAction<File | null>>
  setNewStampFolderId: Dispatch<SetStateAction<string>>
  setNewStampName: Dispatch<SetStateAction<string>>
  setSelectedAssetId: Dispatch<SetStateAction<string>>
  setSelectedLibraryAssetId: Dispatch<SetStateAction<string>>
  setSelectedStampFolderId: Dispatch<SetStateAction<string>>
}

export function useStampLibrary({ ALL_STAMP_FOLDER_ID, UNFILED_STAMP_FOLDER_ID, activeView, assetFolders, bootstrap, confirm, editingAssetFolderId, editingAssetName, editingFolderId, isSaving, newFolderName, newStampDefaultRotation, newStampFile, newStampFolderId, newStampName, replaceAsset, replaceAssetVersion, selectedAssetId, selectedLibraryAsset, selectedStampFolderId, setAssetDialog, setBootstrap, setEditingAssetFolderId, setEditingAssetId, setEditingAssetName, setEditingFolderId, setEditingImageAssetId, setError, setIsSaving, setNewFolderName, setNewStampDefaultRotation, setNewStampFile, setNewStampFolderId, setNewStampName, setSelectedAssetId, setSelectedLibraryAssetId, setSelectedStampFolderId }: StampLibraryOptions) {
  function closeAssetDialog() {
    setAssetDialog('')
    setEditingFolderId('')
    setNewFolderName('')
    setNewStampFile(null)
    setNewStampFolderId('')
    setNewStampName('')
    setNewStampDefaultRotation(0)
    setEditingImageAssetId('')
  }

  function openNewFolderDialog() {
    setError('')
    setEditingFolderId('')
    setNewFolderName('')
    setAssetDialog('folder')
  }

  function openEditFolderDialog(folder: SealAssetFolder) {
    setError('')
    setEditingFolderId(folder.id)
    setNewFolderName(folder.name)
    setAssetDialog('folder')
  }

  function openNewStampDialog() {
    setError('')
    setNewStampName('')
    setNewStampFile(null)
    setNewStampDefaultRotation(0)
    setNewStampFolderId(
      selectedStampFolderId !== ALL_STAMP_FOLDER_ID && selectedStampFolderId !== UNFILED_STAMP_FOLDER_ID
        ? selectedStampFolderId
        : assetFolders[0]?.id ?? '',
    )
    setAssetDialog('stamp')
  }

  async function submitAssetFolder() {
    if (!bootstrap || !hasSealPermission(bootstrap.currentUser, 'asset.folder.manage')) {
      setError('仅管理员可维护印章文件夹')
      return
    }
    const name = newFolderName.trim()
    if (!name) {
      setError('文件夹名称不能为空')
      return
    }
    setIsSaving(true)
    setError('')
    try {
      const response = editingFolderId
        ? await updateAssetFolder(editingFolderId, { name })
        : await createAssetFolder({ name })
      setBootstrap((current) =>
        current
          ? {
              ...current,
              assetFolders: editingFolderId
                ? current.assetFolders.map((folder) => (folder.id === response.folder.id ? response.folder : folder))
                : [response.folder, ...current.assetFolders.filter((folder) => folder.id !== response.folder.id)],
            }
          : current,
      )
      if (!editingFolderId) {
        setSelectedStampFolderId(response.folder.id)
      }
      closeAssetDialog()
    } catch (folderError) {
      const fallbackMessage = editingFolderId ? '文件夹编辑失败' : '文件夹创建失败'
      setError(requestErrorMessage(folderError, fallbackMessage))
    } finally {
      setIsSaving(false)
    }
  }

  async function submitStampAsset() {
    if (!bootstrap || !hasSealPermission(bootstrap.currentUser, 'asset.stamp.manage')) {
      setError('仅管理员可维护公共印章')
      return
    }
    const name = newStampName.trim()
    if (!name) {
      setError('印章名称不能为空')
      return
    }
    if (!newStampFile) {
      setError('请先选择印章图片')
      return
    }
    setIsSaving(true)
    setError('')
    try {
      const response = await uploadAsset({ defaultRotation: newStampDefaultRotation, file: newStampFile, folderId: newStampFolderId, kind: 'stamp', name })
      setBootstrap((current) =>
        current
          ? {
              ...current,
              assets: [response.asset, ...current.assets.filter((asset) => asset.id !== response.asset.id)],
            }
          : current,
      )
      setSelectedAssetId(response.asset.id)
      setSelectedLibraryAssetId(response.asset.id)
      setSelectedStampFolderId(ALL_STAMP_FOLDER_ID)
      closeAssetDialog()
    } catch (assetError) {
      setError(requestErrorMessage(assetError, '印章新增失败'))
    } finally {
      setIsSaving(false)
    }
  }

  function startEditingAsset(asset: SealAssetVersion) {
    setEditingAssetFolderId(asset.folderId)
    setEditingAssetId(asset.id)
    setEditingAssetName(asset.name)
  }

  async function saveAssetMetadata(asset: SealAssetVersion) {
    const name = editingAssetName.trim()
    if (!name) {
      setError(asset.kind === 'stamp' ? '印章名称不能为空' : '签名名称不能为空')
      return
    }
    setIsSaving(true)
    setError('')
    try {
      const response = await updateAsset(asset.id, { folderId: editingAssetFolderId, name })
      replaceAsset(response.asset)
      if (response.asset.kind === 'stamp' && selectedStampFolderId !== ALL_STAMP_FOLDER_ID) {
        setSelectedStampFolderId(response.asset.folderId || UNFILED_STAMP_FOLDER_ID)
      }
      setSelectedLibraryAssetId(response.asset.id)
      setEditingAssetFolderId('')
      setEditingAssetId('')
      setEditingAssetName('')
    } catch (assetError) {
      setError(requestErrorMessage(assetError, '素材编辑失败'))
    } finally {
      setIsSaving(false)
    }
  }

  function openAssetImageSettings(asset: SealAssetVersion) {
    setError('')
    setEditingImageAssetId(asset.id)
    setAssetDialog('image')
  }

  async function deleteAssetFromLibrary(asset: SealAssetVersion) {
    const confirmed = await confirm({
      title: '彻底删除印章',
      message: `确认彻底删除「${asset.name}」？`,
      impact: [
        '该印章及其历史素材版本会从印章库移除。',
        '已导出的归档 PDF 不受影响。',
      ],
      confirmLabel: '删除印章',
      confirmMode: 'hold',
    })
    if (!confirmed) return
    setIsSaving(true)
    setError('')
    try {
      const response = await deleteAsset(asset.id)
      setBootstrap((current) =>
        current
          ? {
              ...current,
              assets: current.assets.filter(
                (item) => item.assetId !== response.deletedAssetId && !response.deletedVersionIds.includes(item.id),
              ),
            }
          : current,
      )
      setSelectedLibraryAssetId('')
      if (selectedAssetId === asset.id || response.deletedVersionIds.includes(selectedAssetId)) {
        setSelectedAssetId('')
      }
    } catch (assetError) {
      setError(requestErrorMessage(assetError, '印章删除失败'))
    } finally {
      setIsSaving(false)
    }
  }

  const replaceAssetImageFromLibrary = useCallback(async (asset: SealAssetVersion, file: File | undefined) => {
    if (!file) return
    setIsSaving(true)
    setError('')
    try {
      const response = await replaceAssetImage(asset.id, file)
      replaceAssetVersion(asset.id, response.asset)
      setSelectedLibraryAssetId(response.asset.id)
      if (selectedAssetId === asset.id) {
        setSelectedAssetId(response.asset.id)
      }
    } catch (assetError) {
      setError(requestErrorMessage(assetError, '素材图片替换失败'))
    } finally {
      setIsSaving(false)
    }
  }, [replaceAssetVersion, selectedAssetId, setError, setIsSaving, setSelectedLibraryAssetId])

  const pasteAssetImageFromLibrary = useCallback((asset: SealAssetVersion, clipboardData: DataTransfer | null) => {
    const file = imageFileFromClipboardData(clipboardData)
    if (!file || !bootstrap || !canManageAsset(asset, bootstrap.currentUser)) return false
    void replaceAssetImageFromLibrary(asset, file)

    return true
  }, [bootstrap, replaceAssetImageFromLibrary])

  useEffect(() => {
    if (activeView !== 'assets' || !selectedLibraryAsset || !bootstrap) return undefined
    const pasteTarget = selectedLibraryAsset
    if (!canManageAsset(pasteTarget, bootstrap.currentUser)) return undefined

    function handlePaste(event: globalThis.ClipboardEvent) {
      if (event.defaultPrevented || isSaving) return
      if (!pasteAssetImageFromLibrary(pasteTarget, event.clipboardData)) return
      event.preventDefault()
    }

    window.addEventListener('paste', handlePaste)

    return () => window.removeEventListener('paste', handlePaste)
  }, [activeView, bootstrap, isSaving, pasteAssetImageFromLibrary, selectedLibraryAsset])

  return { closeAssetDialog, openNewFolderDialog, openEditFolderDialog, openNewStampDialog, submitAssetFolder, submitStampAsset, startEditingAsset, saveAssetMetadata, openAssetImageSettings, deleteAssetFromLibrary, replaceAssetImageFromLibrary, pasteAssetImageFromLibrary }
}

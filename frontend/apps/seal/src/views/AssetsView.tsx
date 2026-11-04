import { Button } from '@trada/ui/controls'
import { FileInput,SelectField } from '@trada/ui/form'
import { ScrollArea } from '@trada/ui/scrollArea'
import { Modal,Panel } from '@trada/ui/surfaces'
import { FolderPlus,Pencil,Save,Stamp } from 'lucide-react'
import type { Dispatch,SetStateAction } from 'react'
import type { SealAssetFolder,SealAssetVersion } from '../../shared/types'
import { type BootstrapPayload } from '../api/client'
import { canManageAsset } from '../appHelpers'
import { StampAssetList } from '../components/StampAssetList'
import { AssetImageSettingsDialog } from '../workspaces/AssetImageSettingsDialog'

type AssetsViewProps = {
  canMaintainStampLibrary: boolean
  selectedStampFolderId: string
  ALL_STAMP_FOLDER_ID: "all-stamps"
  setSelectedStampFolderId: Dispatch<SetStateAction<string>>
  stampLibraryAssets: SealAssetVersion[]
  assetFolders: SealAssetFolder[]
  stampFolderCounts: Map<string, number>
  canManageAssetFolders: boolean
  isSaving: boolean
  openEditFolderDialog: (folder: SealAssetFolder) => void
  UNFILED_STAMP_FOLDER_ID: "unfiled-stamps"
  visibleStampLibraryAssets: SealAssetVersion[]
  selectedLibraryAssetId: string
  editingAssetId: string
  bootstrap: BootstrapPayload
  saveAssetMetadata: (asset: SealAssetVersion) => Promise<void>
  editingAssetName: string
  setEditingAssetName: Dispatch<SetStateAction<string>>
  editingAssetFolderId: string
  setEditingAssetFolderId: Dispatch<SetStateAction<string>>
  setEditingAssetId: Dispatch<SetStateAction<string>>
  setSelectedLibraryAssetId: Dispatch<SetStateAction<string>>
  pasteAssetImageFromLibrary: (asset: SealAssetVersion, clipboardData: DataTransfer | null) => boolean
  startEditingAsset: (asset: SealAssetVersion) => void
  openAssetImageSettings: (asset: SealAssetVersion) => void
  replaceAssetImageFromLibrary: (asset: SealAssetVersion, file: File | undefined) => Promise<void>
  deleteAssetFromLibrary: (asset: SealAssetVersion) => Promise<void>
  setError: Dispatch<SetStateAction<string>>
  assetDialog: "" | "stamp" | "folder" | "image"
  editingFolderId: string
  closeAssetDialog: () => void
  submitAssetFolder: () => Promise<void>
  newFolderName: string
  setNewFolderName: Dispatch<SetStateAction<string>>
  submitStampAsset: () => Promise<void>
  newStampName: string
  setNewStampName: Dispatch<SetStateAction<string>>
  newStampFolderId: string
  setNewStampFolderId: Dispatch<SetStateAction<string>>
  newStampFile: File | null
  setNewStampFile: Dispatch<SetStateAction<File | null>>
  newStampDefaultRotation: number
  setNewStampDefaultRotation: Dispatch<SetStateAction<number>>
  editingImageAsset: SealAssetVersion | null
  onAssetImageSaved: (previousId: string, asset: SealAssetVersion) => void
  setIsSaving: Dispatch<SetStateAction<boolean>>
}

export function AssetsView({
  canMaintainStampLibrary,
  selectedStampFolderId,
  ALL_STAMP_FOLDER_ID,
  setSelectedStampFolderId,
  stampLibraryAssets,
  assetFolders,
  stampFolderCounts,
  canManageAssetFolders,
  isSaving,
  openEditFolderDialog,
  UNFILED_STAMP_FOLDER_ID,
  visibleStampLibraryAssets,
  selectedLibraryAssetId,
  editingAssetId,
  bootstrap,
  saveAssetMetadata,
  editingAssetName,
  setEditingAssetName,
  editingAssetFolderId,
  setEditingAssetFolderId,
  setEditingAssetId,
  setSelectedLibraryAssetId,
  pasteAssetImageFromLibrary,
  startEditingAsset,
  openAssetImageSettings,
  replaceAssetImageFromLibrary,
  deleteAssetFromLibrary,
  setError,
  assetDialog,
  editingFolderId,
  closeAssetDialog,
  submitAssetFolder,
  newFolderName,
  setNewFolderName,
  submitStampAsset,
  newStampName,
  setNewStampName,
  newStampFolderId,
  setNewStampFolderId,
  newStampFile,
  setNewStampFile,
  newStampDefaultRotation,
  setNewStampDefaultRotation,
  editingImageAsset,
  onAssetImageSaved,
  setIsSaving
}: AssetsViewProps) {
  return (
          <section className="assets-view">
            <section className="asset-folder-panel" aria-label="印章文件夹">
              <Panel title="印章文件夹">
                {!canMaintainStampLibrary ? (
                  <p className="permission-note">公共印章和印章文件夹只能由管理员添加、编辑和删除。</p>
                ) : null}
                <ScrollArea className="asset-folder-list-scroll-area" viewportClassName="asset-folder-list" >
                  <button
                    className={selectedStampFolderId === ALL_STAMP_FOLDER_ID ? 'asset-folder-item asset-folder-item--active' : 'asset-folder-item'}
                    type="button"
                    onClick={() => setSelectedStampFolderId(ALL_STAMP_FOLDER_ID)}
                  >
                    <span>全部印章</span>
                    <strong>{stampLibraryAssets.length}</strong>
                  </button>
                  {assetFolders.map((folder) => (
                    <span className="asset-folder-control" key={folder.id}>
                      <button
                        className={selectedStampFolderId === folder.id ? 'asset-folder-item asset-folder-item--active' : 'asset-folder-item'}
                        type="button"
                        onClick={() => setSelectedStampFolderId(folder.id)}
                      >
                        <span>{folder.name}</span>
                        <strong>{stampFolderCounts.get(folder.id) ?? 0}</strong>
                      </button>
                      {canManageAssetFolders ? (
                        <button
                          aria-label={`编辑文件夹 ${folder.name}`}
                          className="asset-folder-edit-button"
                          disabled={isSaving}
                          title="编辑文件夹名称"
                          type="button"
                          onClick={() => openEditFolderDialog(folder)}
                        >
                          <Pencil size={12} />
                        </button>
                      ) : null}
                    </span>
                  ))}
                  <button
                    className={selectedStampFolderId === UNFILED_STAMP_FOLDER_ID ? 'asset-folder-item asset-folder-item--active' : 'asset-folder-item'}
                    type="button"
                    onClick={() => setSelectedStampFolderId(UNFILED_STAMP_FOLDER_ID)}
                  >
                    <span>未分类</span>
                    <strong>{stampFolderCounts.get(UNFILED_STAMP_FOLDER_ID) ?? 0}</strong>
                  </button>
                </ScrollArea>
              </Panel>
            </section>
            <section className="asset-list-panel" aria-label="印章清单">
              <Panel title="印章清单">
                <StampAssetList assets={visibleStampLibraryAssets} folders={assetFolders} showFolders={selectedStampFolderId === ALL_STAMP_FOLDER_ID} selectedAssetId={selectedLibraryAssetId} editingAssetId={editingAssetId} saving={isSaving} canManage={(asset) => canManageAsset(asset, bootstrap.currentUser)} renderEditor={(asset) => (
                        <form
                          className="asset-edit-form"
                          onSubmit={(event) => {
                            event.preventDefault()
                            void saveAssetMetadata(asset)
                          }}
                        >
                          <label>
                            名称
                            <input
                              aria-label={`编辑 ${asset.name} 名称`}
                              value={editingAssetName}
                              onChange={(event) => setEditingAssetName(event.target.value)}
                            />
                          </label>
                          {asset.kind === 'stamp' ? (
                            <SelectField ariaLabel={`移动 ${asset.name} 到文件夹`} emptyLabel="未分类" label="文件夹" options={assetFolders.map((folder) => ({ value: folder.id, label: folder.name }))} sortOptions={false} value={editingAssetFolderId} onChange={setEditingAssetFolderId} />
                          ) : null}
                          <Button disabled={isSaving} icon={<Save size={13} />} type="submit" loading={isSaving}>保存</Button>
                          <Button
                            disabled={isSaving}
                            onClick={() => {
                              setEditingAssetFolderId('')
                              setEditingAssetId('')
                              setEditingAssetName('')
                            }}
                          >
                            取消
                          </Button>
                        </form>
                )} onSelect={setSelectedLibraryAssetId} onPaste={pasteAssetImageFromLibrary} onEdit={startEditingAsset} onImageSettings={openAssetImageSettings} onReplace={(asset, file) => void replaceAssetImageFromLibrary(asset, file)} onDelete={(asset) => void deleteAssetFromLibrary(asset)} onReject={setError} />
              </Panel>
            </section>
            <Modal className="asset-modal"
              closeOnEscape={!isSaving}
              hideCloseButton={isSaving}
              open={assetDialog === 'folder'}
              title={editingFolderId ? '编辑文件夹' : '新增文件夹'}
              onClose={isSaving ? () => undefined : closeAssetDialog}
            >
              <p className="muted">{editingFolderId ? '修改后会同步显示在印章清单和筛选中。' : '用于按公司整理公共印章。'}</p>
              <form
                className="asset-dialog-form"
                onSubmit={(event) => {
                  event.preventDefault()
                  void submitAssetFolder()
                }}
              >
                <label>
                  文件夹名称
                  <input
                    aria-label="文件夹名称"
                    data-modal-initial-focus="true"
                    placeholder="例如：亚太公司"
                    value={newFolderName}
                    onChange={(event) => setNewFolderName(event.target.value)}
                  />
                </label>
                <div className="asset-dialog-actions">
                  <Button disabled={isSaving} onClick={closeAssetDialog}>取消</Button>
                  <Button disabled={isSaving} icon={editingFolderId ? <Save size={14} /> : <FolderPlus size={14} />} type="submit" variant="primary" loading={isSaving}>
                    {editingFolderId ? '保存名称' : '创建文件夹'}
                  </Button>
                </div>
              </form>
            </Modal>
            <Modal className="asset-modal"
              closeOnEscape={!isSaving}
              hideCloseButton={isSaving}
              open={assetDialog === 'stamp'}
              title="新增印章"
              onClose={isSaving ? () => undefined : closeAssetDialog}
            >
              <p className="muted">支持 PNG、JPG、JPEG，保存后进入所选文件夹。</p>
              <form
                className="asset-dialog-form"
                onSubmit={(event) => {
                  event.preventDefault()
                  void submitStampAsset()
                }}
              >
                <label>
                  印章名称
                  <input
                    aria-label="印章名称"
                    data-modal-initial-focus="true"
                    placeholder="例如：亚太合同章"
                    value={newStampName}
                    onChange={(event) => setNewStampName(event.target.value)}
                  />
                </label>
                <SelectField ariaLabel="所属文件夹" emptyLabel="未分类" label="所属文件夹" options={assetFolders.map((folder) => ({ value: folder.id, label: folder.name }))} sortOptions={false} value={newStampFolderId} onChange={setNewStampFolderId} />
                <FileInput
                  accept="image/png,image/jpeg"
                  disabled={isSaving}
                  file={newStampFile}
                  instruction="选择、拖拽或粘贴图片"
                  label="印章图片"
                  placeholder="尚未选择图片"
                  onFileSelect={setNewStampFile}
                  onReject={setError}
                />
                <label>
                  默认旋转角度（度）
                  <input
                    aria-label="新增印章默认旋转角度"
                    max="180"
                    min="-180"
                    step="1"
                    type="number"
                    value={newStampDefaultRotation}
                    onChange={(event) => setNewStampDefaultRotation(Number(event.target.value))}
                  />
                </label>
                <div className="asset-dialog-actions">
                  <Button disabled={isSaving} onClick={closeAssetDialog}>取消</Button>
                  <Button disabled={isSaving} icon={<Stamp size={14} />} type="submit" variant="primary" loading={isSaving}>保存印章</Button>
                </div>
              </form>
            </Modal>
            {assetDialog === 'image' && editingImageAsset ? (
              <AssetImageSettingsDialog
                key={editingImageAsset.id}
                asset={editingImageAsset}
                onClose={closeAssetDialog}
                onError={setError}
                onSaved={onAssetImageSaved}
                onSavingChange={setIsSaving}
              />
            ) : null}
          </section>
  )
}

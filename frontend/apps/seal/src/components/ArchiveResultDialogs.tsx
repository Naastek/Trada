import { CheckCircle2 } from 'lucide-react'
import { Button, ButtonLink } from '@trada/ui/controls'
import { Modal, ModalActions } from '@trada/ui/surfaces'
import type { FeishuBatchFinalizeFile, SealCaseRecord } from '../../shared/types'
import { sealedPdfUrl } from '../api/client'

interface ArchiveResultDialogsProps {
  finalizedCase: SealCaseRecord | null
  finalizedMode?: 'finalize' | 'reexport'
  finalizedBatchFiles: FeishuBatchFinalizeFile[] | null
  canDownloadArchivedPdfs: boolean | null
  canOpenArchive: boolean
  onCloseCase: () => void
  onCloseBatch: () => void
}

export function ArchiveResultDialogs({ finalizedCase, finalizedMode = 'finalize', finalizedBatchFiles, canDownloadArchivedPdfs, canOpenArchive, onCloseCase, onCloseBatch }: ArchiveResultDialogsProps) {
  const isReexport = finalizedMode === 'reexport'
  return <>
        <Modal
          open={Boolean(finalizedCase)}
          title={isReexport ? '重新导出成功' : '正式提交成功'}
          titleIcon={<CheckCircle2 aria-hidden="true" size={18} />}
          onClose={() => onCloseCase()}
        >
          <p>
            {canDownloadArchivedPdfs
              ? canOpenArchive
                ? (isReexport
                    ? '已基于原文件重新生成归档 PDF。你可以现在下载，也可以稍后在“用印归档”中再次下载。'
                    : '归档 PDF 已生成。你可以现在下载，也可以稍后在“用印归档”中再次下载。')
                : (isReexport ? '已基于原文件重新生成归档 PDF。你可以现在下载。' : '归档 PDF 已生成。你可以现在下载。')
              : (isReexport ? '已基于原文件重新生成归档 PDF。当前账号没有下载权限。' : '归档 PDF 已生成。当前账号没有下载权限。')}
          </p>
          <ModalActions align="end">
            <Button onClick={() => onCloseCase()}>{canDownloadArchivedPdfs ? '稍后下载' : '知道了'}</Button>
            {finalizedCase && canDownloadArchivedPdfs ? (
              <ButtonLink
                href={isReexport ? sealedPdfUrl(finalizedCase.id, finalizedCase.updatedAt) : sealedPdfUrl(finalizedCase.id)}
                variant="primary"
                onClick={() => onCloseCase()}
              >
                下载 PDF
              </ButtonLink>
            ) : null}
          </ModalActions>
        </Modal>
        <Modal
          mobilePresentation="sheet"
          open={Boolean(finalizedBatchFiles)}
          title="批量归档完成"
          titleIcon={<CheckCircle2 aria-hidden="true" size={18} />}
          onClose={() => onCloseBatch()}
        >
          <p>{canDownloadArchivedPdfs ? '已为每个附件分别生成归档 PDF，可逐个下载。' : '已分别生成归档 PDF；当前账号没有下载权限。'}</p>
          <div className="feishu-batch-output-list">
            {(finalizedBatchFiles ?? []).map((file) => (
              <div key={file.caseId}>
                <span>附件 {file.attachmentIndex}</span>
                <strong>{file.fileName}</strong>
                {canDownloadArchivedPdfs ? <ButtonLink aria-label={`下载 ${file.fileName}`} href={sealedPdfUrl(file.caseId)}>下载 PDF</ButtonLink> : <span className="muted">无下载权限</span>}
              </div>
            ))}
          </div>
          <ModalActions align="end"><Button onClick={() => onCloseBatch()}>关闭</Button></ModalActions>
        </Modal>
  </>
}

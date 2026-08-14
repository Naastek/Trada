import { DocumentTextError, extractDocumentText, type DocumentMimeType, type DocumentTextExtraction } from '@trada/document-text'

import { HttpError } from './httpError.js'

export type ContractTextExtractor = {
  extract(input: { data: Buffer; mimeType: DocumentMimeType; fileName: string }): Promise<DocumentTextExtraction>
}

export function createContractTextExtractor(): ContractTextExtractor {
  return {
    async extract({ data, mimeType }) {
      try {
        const extraction = await extractDocumentText({ data, mimeType, maxPages: 8, maxCharacters: 60_000, pdfTextStrategy: mimeType === 'application/pdf' ? 'hybrid' : undefined })
        if (extraction.truncated) throw new HttpError(422, `合同共 ${extraction.pagesTotal} 页，当前最多识别前 8 页，请将合同与报价页拆分后重新上传`)
        if (extraction.text.length < 20) throw new HttpError(422, '未能从合同文件中提取足够文字，请上传更清晰的 PDF 或图片')
        if (extraction.text.length > 60_000) throw new HttpError(413, '合同提取文字超过 60,000 字，请拆分文件后重试')
        return extraction
      } catch (error) {
        if (error instanceof HttpError) throw error
        if (error instanceof DocumentTextError) {
          const status = error.code === 'invalid_document' ? 400 : error.code === 'limit_exceeded' ? 422 : 503
          throw new HttpError(status, error.message)
        }
        throw new HttpError(503, '合同 OCR 服务暂时不可用，请稍后重试')
      }
    },
  }
}

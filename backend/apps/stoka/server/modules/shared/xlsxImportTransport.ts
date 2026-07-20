import type { Request, RequestHandler, Response } from 'express'
import multer from 'multer'
import { HttpError } from '../../shared/errors.js'

const XLSX_CONTENT_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
const XLSX_UPLOAD_LIMIT_BYTES = 10 * 1024 * 1024

/**
 * Stoka XLSX imports are intentionally memory-backed: each domain module owns
 * parsing, validation, permissions and transactional confirmation, while this
 * transport layer only normalizes the multipart boundary.
 */
export function createXlsxUpload() {
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: XLSX_UPLOAD_LIMIT_BYTES },
  })
  return {
    single(fieldName: string): RequestHandler {
      const parseUpload = upload.single(fieldName)
      return (request, response, next) => {
        parseUpload(request, response, (error) => {
          if (error instanceof multer.MulterError && error.code === 'LIMIT_FILE_SIZE') {
            next(new HttpError(413, 'XLSX 文件不能超过 10MB'))
            return
          }
          next(error)
        })
      }
    },
  }
}

export function requireUploadedXlsx(request: Request, response: Response, message: string): Buffer | null {
  const file = request.file?.buffer
  if (file) return file
  response.status(400).json({ message })
  return null
}

export function sendXlsx(response: Response, buffer: Buffer, filename: string) {
  response.setHeader('Content-Type', XLSX_CONTENT_TYPE)
  response.setHeader('Content-Disposition', `attachment; filename="${filename}"`)
  response.setHeader('Content-Length', String(buffer.length))
  response.end(buffer)
}

// @vitest-environment node
import express from 'express'
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import { createXlsxUpload, requireUploadedXlsx, sendXlsx } from './xlsxImportTransport.js'

function parseBinary(response: request.Response, callback: (error: Error | null, body: Buffer) => void) {
  response.setEncoding('binary')
  let data = ''
  response.on('data', (chunk: string) => {
    data += chunk
  })
  response.on('end', () => {
    callback(null, Buffer.from(data, 'binary'))
  })
}

describe('xlsx import HTTP transport', () => {
  it('sends templates with the download headers expected by the import UI', async () => {
    const app = express()
    const body = Buffer.from('xlsx-template')
    app.get('/template', (_request, response) => {
      sendXlsx(response, body, 'stoka-template.xlsx')
    })

    const response = await request(app).get('/template').buffer(true).parse(parseBinary).expect(200)

    expect(response.headers['content-type']).toContain('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    expect(response.headers['content-disposition']).toContain('filename="stoka-template.xlsx"')
    expect(response.headers['content-length']).toBe(String(body.length))
    expect(response.body).toEqual(body)
  })

  it('accepts the selected XLSX file and gives the caller-specific message when it is absent', async () => {
    const app = express()
    const upload = createXlsxUpload()
    app.post('/preview', upload.single('file'), (request, response) => {
      const file = requireUploadedXlsx(request, response, '请上传库存数据文件')
      if (!file) return
      response.json({ byteLength: file.length })
    })

    await request(app).post('/preview').expect(400, { message: '请上传库存数据文件' })
    await request(app)
      .post('/preview')
      .attach('file', Buffer.from('xlsx-content'), 'inventory.xlsx')
      .expect(200, { byteLength: 'xlsx-content'.length })
  })
})

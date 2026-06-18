import { describe, expect, it } from 'vitest'

import { createPdfConverter } from './documentConverter.js'

describe('Seal document converter', () => {
  it('reports missing LibreOffice as a server configuration error', async () => {
    const convert = createPdfConverter('/definitely/missing/soffice')

    await expect(convert(Buffer.from('fake-docx'), 'contract.docx')).rejects.toMatchObject({
      status: 503,
      message: expect.stringContaining('LibreOffice'),
    })
  })
})

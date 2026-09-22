import { describe, expect, it } from 'vitest'
import { compareDriverInformation } from './driverChecks.js'
import type { Material, DriverField } from './types.js'

function sources(): Material[] {
  const base = { digest: 'fixture', mimeType: 'text/plain', status: 'ready' as const, pages: 1, rows: [], observations: [], originalUrl: '/original' }
  const driver = [{ label: '司机', value: '测试司机' }, { label: '电话', value: '13800000000' }, { label: '车牌号', value: '沪A12345' }]
  const fields: DriverField[] = ['driverName', 'driverPhone', 'vehiclePlate']
  return [
    { ...base, id: 'document', name: 'unrelated-name.pdf', kind: 'delivery', driverObservations: driver.map((item, i) => ({ field: fields[i], raw: item.value, value: item.value, evidence: { fileId: 'document', id: fields[i], page: 1, x: 0, y: 0, width: 10, height: 10, pageWidth: 100, pageHeight: 100, imageUrl: '/crop', pageUrl: '/page' } })) },
    { ...base, id: 'text', name: 'not-a-driver-name.txt', kind: 'driver', textContent: '司机：测试司机', supplementalFields: driver },
  ]
}
describe('delivery-wide driver checks', () => {
  it('compares three fields and never invents screenshots for pasted text', () => {
    const checks = compareDriverInformation(sources())
    expect(checks.map((check) => check.status)).toEqual(['consistent', 'consistent', 'consistent'])
    expect(checks[0].sources[0].evidence?.imageUrl).toBe('/crop')
    expect(checks[0].sources[1].evidence).toBeUndefined()
  })
  it('keeps conflicting duplicate text values rather than selecting a convenient match', () => {
    const materials = sources()
    materials[1].supplementalFields!.push({ label: '电话', value: '13900000000' })
    const result = compareDriverInformation(materials)
    expect(result[1].status).toBe('conflict')
    expect(result[1].sources).toHaveLength(3)
  })
  it('does not call a one-sided value or missing original screenshot consistent', () => {
    const materials = sources()
    materials[1].supplementalFields = []
    expect(compareDriverInformation(materials).every((check) => check.status === 'missing')).toBe(true)
    const missingCrop = sources()
    missingCrop[0].driverObservations![0].evidence.imageUrl = ''
    expect(compareDriverInformation(missingCrop)[0].status).toBe('missing')
  })
})

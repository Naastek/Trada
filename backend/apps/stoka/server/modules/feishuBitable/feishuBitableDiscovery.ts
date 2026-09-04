import type { FeishuBitableClient } from './feishuBitableClient.js'
import type { DiscoveredTable } from './feishuBitableContract.js'
import { unwrapFeishuText } from './feishuBitableMapping.js'

// Include text/linked values from every page, including newly appended customers.
// Discovery only offers candidates; it never creates or guesses value mappings.
export function discoverTable(
  table: { tableId: string; tableName: string },
  fields: Awaited<ReturnType<FeishuBitableClient['listFields']>>,
  records: Awaited<ReturnType<FeishuBitableClient['listRecords']>>,
  valueFieldNames: string[],
): DiscoveredTable {
  const options = new Map(fields.map(field => [field.fieldName, new Set(field.options ?? [])]))
  const valueFields = new Set(valueFieldNames)
  for (const record of records) {
    for (const [name, raw] of Object.entries(record.fields)) {
      if (!valueFields.has(name)) continue
      const value = unwrapFeishuText(raw)
      if (value) options.get(name)?.add(value)
    }
  }
  return {
    ...table,
    fieldNames: fields.map(field => field.fieldName),
    fields: fields.map(field => ({ ...field, options: [...(options.get(field.fieldName) ?? [])] })),
  }
}

export type InventoryImportTemplate = {
  id: string
  name: string
  isDefault: boolean
  totalRowPolicy: 'ignore' | 'include'
  sheetProductMappings: Record<string, string>
  ignoredSheetNames: string[]
  warehouseColumn: string
  quantityColumn: string
  dataStartRow: number
  quantityUnit: 'ton' | 'kilogram'
  warehouseMappings: Record<string, string | null>
}

export type InventoryImportTemplateDraft = Omit<InventoryImportTemplate, 'id'>

export type FeishuInventorySourceRules = {
  totalRowPolicy: 'ignore' | 'include'
  sheetProductMappings: Record<string, string>
  ignoredSheetNames: string[]
  warehouseMappings: Record<string, string | null>
}

export type FeishuInventorySettings = {
  configured: boolean
  sourceUrl: string | null
  rules: FeishuInventorySourceRules | null
  credentialsConfigured: boolean
  documentTitle: string | null
  revision: string | null
  lastReadAt: string | null
  lastReadStatus: 'success' | 'failed' | null
  lastReadError: string | null
  lastSyncAt: string | null
  lastSyncStatus: 'success' | 'failed' | null
  lastSyncError: string | null
  lastSnapshotId: string | null
}

export type FeishuInventorySheet = {
  sheetId: string
  sheetName: string
  rowCount: number
  sourceWarehouses: string[]
  inventoryDate: string | null
  transitDate: string | null
  scheduleYear: number | null
  errors: Array<{ message: string; rowNumber?: number; column?: string }>
}

export type FeishuInventoryInspection = {
  sourceUrl: string
  documentTitle: string
  readAt: string
  revision: number
  sheets: FeishuInventorySheet[]
}

export type FeishuInventoryPreview = {
  sourceTitle: string
  sourceUrl: string
  readAt: string
  expiresAt: string | null
  sourceRevision: number
  templateName: string
  summary: {
    inventoryRows: number
    inventoryChangedRows: number
    inventoryZeroRows: number
    transitRows: number
    transitTotalTon: string
    inventoryTotalTon: string
    removedTransitRows: number
    /** Old local rows absent from this complete Feishu source are retired on confirmation. */
    removedInventoryRows?: number
    errorCount: number
  }
  sheets: Array<{
    sheetName: string
    productId: string
    productName: string
    inventoryDate: string | null
    transitDate: string | null
    scheduleYear: number | null
    inventoryTotalTon: string
    transitTotalTon: string
    inventoryRows: number
    transitRows: number
    transitReconciliation?: { rowNumber: number; sourceTotalTon: string | null; importedTotalTon: string; matches: boolean } | null
  }>
  inventoryRows: Array<{
    sheetName: string
    rowNumber: number
    warehouseName: string
    productName: string
    previousQuantityTon: string | null
    quantityTon: string
    balanceDate: string
    previousBalanceDate: string | null
    changeTon: string
    status: 'new' | 'changed' | 'unchanged'
  }>
  /** Optional during the API transition so an older preview remains readable. */
  removedInventoryRows?: Array<{
    id: string
    warehouseId: string
    productId: string
    warehouseName: string
    productName: string
    previousQuantityTon: string
    previousBalanceDate: string | null
  }>
  transitRows: Array<{
    sheetName: string
    rowNumber: number
    warehouseName: string
    productName: string
    scheduleYear: number
    scheduleWeek: number
    availableDate: string
    quantityTon: string
    previousQuantityTon: string | null
    changeTon: string
    status: 'new' | 'changed' | 'unchanged'
  }>
  removedTransitRows: Array<{
    sheetName: string
    rowNumber: number
    warehouseName: string
    productName: string
    scheduleYear: number
    scheduleWeek: number
    availableDate: string
    quantityTon: string
    previousQuantityTon: string | null
    changeTon: string
    status: 'new' | 'changed' | 'unchanged'
  }>
  errors: Array<{
    sheetName: string
    rowNumber?: number
    dataType: 'inventory' | 'transit' | 'mapping' | 'date' | 'source'
    message: string
    sourceWarehouse?: string
  }>
  confirmationToken?: string
}

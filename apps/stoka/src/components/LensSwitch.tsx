import { SegmentedControl } from './SegmentedControl'

export type CoverageLens = 'customer_product' | 'warehouse_product' | 'customer_warehouse'

const lensOptions: Array<{ value: CoverageLens; label: string }> = [
  { value: 'customer_product', label: '客户 x SKU' },
  { value: 'warehouse_product', label: '仓库 x SKU' },
  { value: 'customer_warehouse', label: '客户 x 大仓' },
]

export function LensSwitch({ value, onChange }: { value: CoverageLens; onChange: (value: CoverageLens) => void }) {
  return (
    <SegmentedControl
      label="覆盖视角"
      value={value}
      options={lensOptions}
      onChange={(nextValue) => onChange(nextValue as CoverageLens)}
    />
  )
}

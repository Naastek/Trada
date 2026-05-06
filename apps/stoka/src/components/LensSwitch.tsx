export type CoverageLens = 'customer_product' | 'warehouse_product' | 'customer_dc'

const lensOptions: Array<{ value: CoverageLens; label: string }> = [
  { value: 'customer_product', label: '客户 x SKU' },
  { value: 'warehouse_product', label: '仓库 x SKU' },
  { value: 'customer_dc', label: '客户 x DC' },
]

export function LensSwitch({ value, onChange }: { value: CoverageLens; onChange: (value: CoverageLens) => void }) {
  return (
    <div className="lens-switch" role="tablist" aria-label="覆盖视角">
      {lensOptions.map((option) => (
        <button
          key={option.value}
          className={value === option.value ? 'lens-switch__item lens-switch__item--active' : 'lens-switch__item'}
          type="button"
          role="tab"
          aria-selected={value === option.value}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  )
}

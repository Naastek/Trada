import { SegmentedControl } from './SegmentedControl'

export function CustomerContextBar({
  currentCustomerName,
  options,
  value,
  onChange,
  facts = [],
  actions,
}: {
  currentCustomerName: string
  options: Array<{ value: string; label: string }>
  value: string
  onChange: (value: string) => void
  facts?: Array<{ label: string; value: string }>
  actions?: React.ReactNode
}) {
  return (
    <section className="customer-context-bar" aria-label="当前客户上下文">
      <div className="customer-context-bar__title">
        <span>当前客户</span>
        <strong>{currentCustomerName || '未选择'}</strong>
      </div>
      <SegmentedControl label="客户" value={value} options={options} onChange={onChange} />
      {facts.length ? (
        <div className="customer-context-bar__facts">
          {facts.map((fact) => (
            <span key={fact.label}>
              {fact.label}
              <strong>{fact.value}</strong>
            </span>
          ))}
        </div>
      ) : null}
      {actions ? <div className="customer-context-bar__actions">{actions}</div> : null}
    </section>
  )
}

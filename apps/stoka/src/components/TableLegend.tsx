export type TableLegendItem = {
  label: string
  tone: string
}

export function TableLegend({
  label,
  note,
  items,
}: {
  label: string
  note?: string
  items: TableLegendItem[]
}) {
  return (
    <div className="table-legend">
      {note ? <span className="table-legend__note">{note}</span> : null}
      <ul aria-label={label} className="table-legend__items">
        {items.map((item) => (
          <li key={item.label}>
            <span className={`table-legend__swatch table-legend__swatch--${item.tone}`} aria-hidden="true" />
            <span>{item.label}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}

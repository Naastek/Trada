import { ScrollArea } from '@trada/ui/scrollArea'
import { type CSSProperties, useLayoutEffect, useRef, useState } from 'react'
import { cropMarkPath, fieldText, labelContents, templatePlan, type Template } from './model'

export function LabelPreview({ template, onOverflow, print = false, activeIndex = 0, onSelect }: { template: Template; onOverflow?: (value: boolean) => void; print?: boolean; activeIndex?: number; onSelect?: (index: number) => void }) {
  const root = useRef<HTMLDivElement>(null)
  const [fit, setFit] = useState(0.7)
  const plan = templatePlan(template), factor = template.layout.scale / 100
  const contents = labelContents(template)
  useLayoutEffect(() => {
    const el = root.current
    if (!el || print) return
    let active = true
    const check = () => {
      if (!active) return
      const cards = Array.from(el.querySelectorAll<HTMLElement>('.label-card-content'))
      onOverflow?.(cards.some(card => card.scrollHeight > card.clientHeight + 1 || card.scrollWidth > card.clientWidth + 1))
      if (el.clientWidth && el.clientHeight) setFit(Math.max(0.1, Math.min((el.clientWidth - 32) / (plan.paperWidth * 96 / 25.4), (el.clientHeight - 32) / (plan.paperHeight * 96 / 25.4))))
    }
    check()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(check)
    observer?.observe(el)
    el.querySelectorAll('.label-card-content').forEach(card => observer?.observe(card))
    void document.fonts?.ready.then(check)
    return () => { active = false; observer?.disconnect() }
  }, [template, onOverflow, print, plan.paperWidth, plan.paperHeight])
  if (!plan.previewValid || (print && !plan.valid)) return null
  const pages = <div className={print ? undefined : 'label-preview-pages'} style={print ? undefined : { zoom: fit }}>
    {Array.from({ length: plan.pages }, (_, page) => <section aria-label={`A4 第 ${page + 1} 页`} className="label-paper" key={page} style={{ width: `${plan.paperWidth}mm`, height: `${plan.paperHeight}mm`, padding: `${template.layout.margin}mm`, gridTemplateColumns: `repeat(${plan.columns}, ${plan.cardWidth}mm)`, gridAutoRows: `${plan.cardHeight}mm`, gap: `${template.layout.gap}mm` } as CSSProperties}>
      {Array.from({ length: Math.min(plan.capacity, plan.total - page * plan.capacity) }, (_, index) => {
        const sampleIndex = template.contentMode === 'different' ? page * plan.capacity + index : 0
        const content = contents[sampleIndex]
        const selectable = !print && template.contentMode === 'different' && onSelect
        return <article className={`label-card${selectable && activeIndex === sampleIndex ? ' label-card-selected' : ''}`} key={index} role={selectable ? 'button' : undefined} tabIndex={selectable ? 0 : undefined} aria-label={selectable ? `编辑样品 ${sampleIndex + 1}` : undefined} aria-pressed={selectable ? activeIndex === sampleIndex : undefined} onClick={selectable ? () => onSelect(sampleIndex) : undefined} onKeyDown={selectable ? e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect(sampleIndex) } } : undefined} style={{ padding: `${3 * factor}mm`, fontSize: `${3.2 * factor}mm`, borderWidth: template.layout.border === 'double' ? '0.8mm' : '0.2mm', borderRadius: template.layout.rounded ? '2mm' : '0', borderStyle: template.layout.border ?? 'solid' }}>
          <div className="label-card-content">{content.fields.map(field => field.kind === 'title' ? <div className="label-card-title" key={field.id}>{fieldText(field, content) || '\u00a0'}</div> : <div className="label-card-line" key={field.id}><strong>{field.label}：</strong><span>{fieldText(field, content) || '\u00a0'}</span></div>)}</div>
        </article>
      })}
      {!print && template.layout.cropMarks && plan.valid && <svg className="label-crop-marks" aria-label="裁切标记" viewBox={`0 0 ${plan.paperWidth} ${plan.paperHeight}`}><path d={cropMarkPath(plan, template.layout, Math.min(plan.capacity, plan.total - page * plan.capacity))} fill="none" stroke="black" strokeWidth="0.15" /></svg>}
    </section>)}
  </div>
  return print ? <div ref={root} className="label-print-document">{pages}</div> : <ScrollArea className="label-preview-scroll-area" viewportClassName="label-preview-scroll" ref={root}>{pages}</ScrollArea>
}

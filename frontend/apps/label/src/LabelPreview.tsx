import { type CSSProperties, useLayoutEffect, useRef } from 'react'
import { fieldText, pagePlan, type Template } from './model'
export function LabelPreview({ template, onOverflow, print = false }: { template: Template; onOverflow?: (value: boolean) => void; print?: boolean }) {
  const content = useRef<HTMLDivElement>(null)
  const plan = pagePlan(template.layout), factor = template.layout.scale / 100
  useLayoutEffect(() => {
    const el = content.current
    if (!el || !onOverflow) return
    let active = true
    const check = () => { if (active) onOverflow(el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1) }
    check()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(check)
    observer?.observe(el)
    void document.fonts?.ready.then(check)
    return () => { active = false; observer?.disconnect() }
  }, [template, onOverflow])
  if (!plan.valid) return null
  return <div className={print ? 'label-print-document' : 'label-preview-pages'}>{Array.from({ length: plan.pages }, (_, page) => <section aria-label={`A4 第 ${page + 1} 页`} className="label-paper" key={page} style={{ width: `${plan.paperWidth}mm`, height: `${plan.paperHeight}mm`, padding: `${template.layout.margin}mm`, gridTemplateColumns: `repeat(${plan.columns}, ${plan.cardWidth}mm)`, gridAutoRows: `${plan.cardHeight}mm`, gap: `${template.layout.gap}mm` } as CSSProperties}>
    {Array.from({ length: Math.min(plan.capacity, plan.total - page * plan.capacity) }, (_, index) => <article className="label-card" key={index} style={{ padding: `${3 * factor}mm`, fontSize: `${3.2 * factor}mm`, borderWidth: `${0.2 * factor}mm` }}><div className="label-card-content" ref={page === 0 && index === 0 ? content : undefined}>
      {template.fields.map(field => field.kind === 'title' ? <div className="label-card-title" key={field.id}>{fieldText(field, template) || '\u00a0'}</div> : <div className="label-card-line" key={field.id}><strong>{field.label}：</strong><span>{fieldText(field, template) || '\u00a0'}</span></div>)}
    </div></article>)}
  </section>)}</div>
}

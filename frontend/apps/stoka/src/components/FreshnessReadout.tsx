import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { FloatingPopover } from '@trada/ui/floating'
import feishuLogo from '../assets/feishu-logo.ico'

export function FreshnessReadout({ icon, label, value, description }: { icon: ReactNode; label: string; value: string; description: string }) {
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLButtonElement>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const id = useId()
  const cancel = () => { if (timer.current) clearTimeout(timer.current) }
  const show = () => { cancel(); setOpen(true) }
  const leave = () => { cancel(); timer.current = setTimeout(() => { if (document.activeElement !== anchor.current) setOpen(false) }, 120) }
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current) }, [])
  return <>
    <button ref={anchor} type="button" className="stoka-freshness-readout" aria-label={label} aria-describedby={open ? id : undefined}
      aria-expanded={open} onPointerEnter={show} onPointerLeave={leave} onFocus={show} onBlur={() => setOpen(false)} onClick={show}>
      {icon}<span className="sr-only">{label}</span><span aria-hidden="true">{value}</span>
    </button>
    <FloatingPopover open={open} onClose={() => setOpen(false)} anchorRef={anchor} role="tooltip" label={label} id={id}
      placement="bottom-start" width={260} onPointerEnter={cancel} onPointerLeave={leave}>
      {description}
    </FloatingPopover>
  </>
}

// Original icon from https://www.feishu.cn/favicon.ico, stored locally unchanged.
export function FeishuMark() {
  return <img src={feishuLogo} width={16} height={16} alt="" aria-hidden="true" draggable={false} />
}

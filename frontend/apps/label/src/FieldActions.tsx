import { useCallback, useId, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, MoreHorizontal, Trash2 } from 'lucide-react'
import { Button, IconButton } from '@trada/ui/controls'
import { FloatingPopover } from '@trada/ui/floating'

export function FieldActions({ label, first, last, onMove, onRemove }: { label: string; first: boolean; last: boolean; onMove: (direction: number) => void; onRemove: () => void }) {
  const anchor = useRef<HTMLButtonElement>(null)
  const setAnchor = useCallback((node: HTMLSpanElement | null) => { anchor.current = node?.querySelector('button') ?? null }, [])
  const id = useId()
  const [open, setOpen] = useState(false)
  function act(action: () => void) { setOpen(false); action() }
  return <>
    <span ref={setAnchor}><IconButton aria-haspopup="menu" aria-controls={open ? id : undefined} label={`${label}字段操作`} icon={<MoreHorizontal size={15} />} aria-expanded={open} onClick={() => setOpen(!open)} /></span>
    <FloatingPopover id={id} role="menu" open={open} onClose={() => setOpen(false)} anchorRef={anchor} label={`${label}字段操作`} mobileSheet width={150} initialFocus className="label-field-menu">
      <Button role="menuitem" icon={<ArrowUp size={14} />} disabled={first} onClick={() => act(() => onMove(-1))}>上移</Button>
      <Button role="menuitem" icon={<ArrowDown size={14} />} disabled={last} onClick={() => act(() => onMove(1))}>下移</Button>
      <Button role="menuitem" variant="danger-subtle" icon={<Trash2 size={14} />} onClick={() => act(onRemove)}>删除字段</Button>
    </FloatingPopover>
  </>
}

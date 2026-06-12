import { X } from 'lucide-react'
import { MotionSurface } from '@trada/ui/motion'

function classNames(values: Array<string | false | null | undefined>) {
  return values.filter(Boolean).join(' ')
}

export function Modal({
  title,
  open,
  onClose,
  children,
  className,
  hideCloseButton = false,
  titleIcon,
}: {
  title: string
  open: boolean
  onClose: () => void
  children: React.ReactNode
  className?: string
  hideCloseButton?: boolean
  titleIcon?: React.ReactNode
}) {
  if (!open) return null
  return (
    <div className="modal-backdrop" role="presentation">
      <MotionSurface
        as="section"
        className={classNames(['modal-panel', className])}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        variant="dialog"
      >
        <div className="modal-heading">
          <div className="modal-heading__title">
            {titleIcon}
            <h2>{title}</h2>
          </div>
          {hideCloseButton ? null : (
            <button className="icon-button icon-button--light" type="button" onClick={onClose} title="关闭" aria-label="关闭弹窗">
              <X aria-hidden="true" size={16} />
            </button>
          )}
        </div>
        {children}
      </MotionSurface>
    </div>
  )
}

export function ModalActions({
  align = 'start',
  children,
  className,
}: {
  align?: 'start' | 'center' | 'end'
  children: React.ReactNode
  className?: string
}) {
  return (
    <div className={classNames(['form-actions', 'modal-actions', `modal-actions--${align}`, className])}>
      {children}
    </div>
  )
}

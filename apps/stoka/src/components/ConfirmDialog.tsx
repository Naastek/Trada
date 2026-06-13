import { useEffect, useState } from 'react'
import { Modal } from '@trada/ui/surfaces'

export function ConfirmDialog({
  open,
  title,
  message,
  impact,
  requiredText,
  confirmLabel = '确认',
  onConfirm,
  onCancel,
}: {
  open: boolean
  title: string
  message: string
  impact?: string[]
  requiredText?: string
  confirmLabel?: string
  onConfirm: () => void
  onCancel: () => void
}) {
  const [input, setInput] = useState('')
  useEffect(() => {
    if (open) setInput('')
  }, [open])
  const canConfirm = !requiredText || input === requiredText
  return (
    <Modal title={title} open={open} onClose={onCancel}>
      <div className="stack">
        <p className="confirm-message">{message}</p>
        {impact?.length ? (
          <ul className="confirm-impact">
            {impact.map((item) => <li key={item}>{item}</li>)}
          </ul>
        ) : null}
        {requiredText ? (
          <label className="field-label">
            输入"{requiredText}"后确认
            <input className="table-input" value={input} onChange={(event) => setInput(event.target.value)} />
          </label>
        ) : null}
        <div className="form-actions">
          <button className="danger-button" type="button" disabled={!canConfirm} onClick={onConfirm}>{confirmLabel}</button>
          <button className="secondary-button" type="button" onClick={onCancel}>取消</button>
        </div>
      </div>
    </Modal>
  )
}

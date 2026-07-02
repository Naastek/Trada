import { useEffect, useState } from 'react'
import { Button, FormActions, Modal, Stack } from './Primitives'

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
      <Stack>
        <p className="confirm-message">{message}</p>
        {impact?.length ? (
          <ul className="confirm-impact">
            {impact.map((item) => <li key={item}>{item}</li>)}
          </ul>
        ) : null}
        {requiredText ? (
          <label className="field-label">
            输入"{requiredText}"后确认
            <input autoFocus className="table-input" value={input} onChange={(event) => setInput(event.target.value)} />
          </label>
        ) : null}
        <FormActions>
          <Button autoFocus={!requiredText} disabled={!canConfirm} variant="danger" onClick={onConfirm}>{confirmLabel}</Button>
          <Button onClick={onCancel}>取消</Button>
        </FormActions>
      </Stack>
    </Modal>
  )
}

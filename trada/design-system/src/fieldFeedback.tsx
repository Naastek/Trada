import { useId, type ReactNode } from 'react'
import type { FieldHighlight } from './form'

// FieldFrame owns presentation only. App validation and save results remain caller-owned.
export function fieldStateClassName(highlight: boolean | FieldHighlight, extra?: string, invalid = false) {
  const isRequired = highlight === true || highlight === 'required'
  return ['field', extra, isRequired ? 'field--missing' : '', highlight === 'optional' ? 'field--optional' : '', invalid ? 'field--invalid' : '']
    .filter(Boolean).join(' ')
}

export function FieldFrame({ label, highlight = false, hint, error, description, className, children, messageId, htmlFor }: {
  label?: ReactNode
  highlight?: boolean | FieldHighlight
  hint?: ReactNode
  error?: ReactNode
  description?: ReactNode
  className?: string
  children: ReactNode
  messageId?: string
  htmlFor?: string
}) {
  const generatedId = useId()
  const id = messageId ?? generatedId
  return <label className={fieldStateClassName(highlight, className, Boolean(error))} htmlFor={htmlFor}>
    {label !== undefined ? <span id={`${id}-label`}>{label}</span> : null}
    {children}
    {description ? <small className="field__description" id={`${id}-description`}>{description}</small> : null}
    {hint ? <small className="field__hint">{hint}</small> : null}
    {error ? <small className="field__error" id={`${id}-error`} role="alert">{error}</small> : null}
  </label>
}

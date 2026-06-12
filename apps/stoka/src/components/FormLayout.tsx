import type { FormHTMLAttributes, ReactNode } from 'react'

type FormGridVariant = 'default' | 'compact' | 'filters'

function formGridClassName(variant: FormGridVariant) {
  if (variant === 'compact') return 'form-grid form-grid--compact'
  if (variant === 'filters') return 'form-grid form-grid--filters'
  return 'form-grid'
}

export function FormGrid({
  variant = 'default',
  children,
  ...rest
}: Omit<FormHTMLAttributes<HTMLFormElement>, 'className' | 'children'> & {
  variant?: FormGridVariant
  children: ReactNode
}) {
  return (
    <form className={formGridClassName(variant)} {...rest}>
      {children}
    </form>
  )
}

export function FilterGrid({ variant = 'filters', children }: { variant?: FormGridVariant; children: ReactNode }) {
  return <div className={formGridClassName(variant)}>{children}</div>
}

export function FormActions({ inline = false, children }: { inline?: boolean; children: ReactNode }) {
  return <div className={inline ? 'form-actions form-actions--inline' : 'form-actions'}>{children}</div>
}

export function FormSummary({
  tone = 'plain',
  children,
}: {
  tone?: 'plain' | 'stats' | 'errors'
  children: ReactNode
}) {
  const className =
    tone === 'plain' ? 'form-summary' : tone === 'stats' ? 'form-summary form-summary--stats' : 'form-summary form-summary--errors'
  return <div className={className}>{children}</div>
}

import type { AnchorHTMLAttributes, ButtonHTMLAttributes, ReactNode } from 'react'
import { LoaderCircle } from 'lucide-react'

type NativeButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'>

export type ButtonVariant = 'primary' | 'secondary' | 'danger' | 'black'

export function Button({
  variant = 'secondary',
  icon,
  children,
  className,
  type = 'button',
  loading,
  loadingLabel,
  disabled,
  onClick,
  ...rest
}: NativeButtonProps & {
  variant?: ButtonVariant
  icon?: ReactNode
  children: ReactNode
  loading?: boolean
  loadingLabel?: string
}) {
  return (
    <button {...rest} className={[`${variant}-button`, loading !== undefined ? 'trada-button-feedback' : '', loading ? 'trada-button--loading' : '', className].filter(Boolean).join(' ')} type={type}
      disabled={disabled} aria-busy={loading || rest['aria-busy'] || undefined} aria-disabled={loading || disabled || rest['aria-disabled'] || undefined}
      onClick={(event) => { if (loading) { event.preventDefault(); event.stopPropagation(); return }; onClick?.(event) }}>
      {loading === undefined ? <>{icon}{children}</> : <>
        <span aria-hidden={loading || undefined} className="trada-button__content">{icon}{children}</span>
        <span aria-hidden={!loading || undefined} className="trada-button__progress"><LoaderCircle aria-hidden="true" className="trada-button__spinner" size={14} />{loadingLabel ?? children}</span>
      </>}
    </button>
  )
}

export function ButtonLink({
  variant = 'secondary',
  icon,
  children,
  className,
  ...rest
}: Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'children'> & {
  variant?: ButtonVariant
  icon?: ReactNode
  children: ReactNode
}) {
  return (
    <a className={[`${variant}-button`, className].filter(Boolean).join(' ')} {...rest}>
      {icon}
      {children}
    </a>
  )
}

export function IconButton({
  label,
  icon,
  light = true,
  className,
  type = 'button',
  ...rest
}: NativeButtonProps & {
  label: string
  icon: ReactNode
  light?: boolean
}) {
  return (
    <button
      aria-label={label}
      className={['icon-button', light ? 'icon-button--light' : '', className].filter(Boolean).join(' ')}
      title={label}
      type={type}
      {...rest}
    >
      {icon}
    </button>
  )
}

export function TextAction({
  danger = false,
  icon,
  children,
  className,
  type = 'button',
  ...rest
}: NativeButtonProps & {
  danger?: boolean
  icon?: ReactNode
  children: ReactNode
}) {
  return (
    <button
      className={['text-action', danger ? 'text-action--danger' : '', className].filter(Boolean).join(' ')}
      type={type}
      {...rest}
    >
      {icon}
      {children}
    </button>
  )
}

export function TextActionLink({
  danger = false,
  icon,
  children,
  className,
  ...rest
}: Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'children'> & {
  danger?: boolean
  icon?: ReactNode
  children: ReactNode
}) {
  return (
    <a className={['text-action', danger ? 'text-action--danger' : '', className].filter(Boolean).join(' ')} {...rest}>
      {icon}
      {children}
    </a>
  )
}

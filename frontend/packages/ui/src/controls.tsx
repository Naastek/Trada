import type { AnchorHTMLAttributes, ButtonHTMLAttributes, ReactNode } from 'react'

type NativeButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'>

export type ButtonVariant = 'primary' | 'secondary' | 'danger' | 'black'

export function Button({
  variant = 'secondary',
  icon,
  children,
  className,
  type = 'button',
  ...rest
}: NativeButtonProps & {
  variant?: ButtonVariant
  icon?: ReactNode
  children: ReactNode
}) {
  return (
    <button className={[`${variant}-button`, className].filter(Boolean).join(' ')} type={type} {...rest}>
      {icon}
      {children}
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

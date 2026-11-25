import type { HTMLAttributes, ReactNode } from 'react'

function classNames(values: Array<string | false | null | undefined>) {
  return values.filter(Boolean).join(' ')
}

export type StatusBadgeTone = 'neutral' | 'info' | 'ok' | 'warning' | 'danger'

export interface StatusBadgeProps extends HTMLAttributes<HTMLSpanElement> {
  tone?: StatusBadgeTone
  children: ReactNode
}

export function StatusBadge({
  tone = 'neutral',
  className,
  children,
  ...rest
}: StatusBadgeProps) {
  return (
    <span
      {...rest}
      className={classNames(['trada-status-badge', `trada-status-badge--${tone}`, className])}
      data-tone={tone}
    >
      {children}
    </span>
  )
}

export interface FullscreenStateProps {
  children: ReactNode
  className?: string
  loading?: boolean
}

export function FullscreenState({
  children,
  className,
  loading = false,
}: FullscreenStateProps) {
  return (
    <main
      className={classNames([
        'loading-screen',
        'trada-fullscreen-state',
        loading && 'trada-fullscreen-state--loading',
        className,
      ])}
    >
      <div className="trada-fullscreen-state__content">{children}</div>
    </main>
  )
}

export interface LoadingStateProps {
  message?: ReactNode
  className?: string
}

export function LoadingState({
  message = '加载中...',
  className,
}: LoadingStateProps) {
  return (
    <p className={classNames(['loading-state', className])} aria-live="polite">
      {message}
    </p>
  )
}

export interface EmptyStateProps {
  title?: ReactNode
  message?: ReactNode
  action?: ReactNode
  className?: string
}

export function EmptyState({
  title = '暂无数据',
  message,
  action,
  className,
}: EmptyStateProps) {
  return (
    <div className={classNames(['empty-state', className])}>
      {title ? <strong>{title}</strong> : null}
      {message ? <span>{message}</span> : null}
      {action}
    </div>
  )
}

export interface ErrorStateProps {
  title?: ReactNode
  message: ReactNode
  action?: ReactNode
  className?: string
}

export function ErrorState({
  title,
  message,
  action,
  className,
}: ErrorStateProps) {
  return (
    <div className={classNames(['error-message', className])} role="alert">
      {title ? <strong>{title}</strong> : null}
      <span>{message}</span>
      {action}
    </div>
  )
}

export interface SuccessStateProps {
  message: ReactNode
  className?: string
}

export function SuccessState({
  message,
  className,
}: SuccessStateProps) {
  return (
    <p className={classNames(['success-message', className])} aria-live="polite">
      {message}
    </p>
  )
}

export interface PermissionGateProps {
  allowed: boolean
  children: ReactNode
  fallback?: ReactNode
}

export function PermissionGate({
  allowed,
  children,
  fallback,
}: PermissionGateProps) {
  return allowed ? <>{children}</> : <>{fallback ?? null}</>
}

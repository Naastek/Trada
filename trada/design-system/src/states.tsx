import type { CSSProperties, HTMLAttributes, ReactNode } from 'react'
import { AlertCircle, AlertTriangle, Check, Info, LoaderCircle, Minus } from 'lucide-react'

function classNames(values: Array<string | false | null | undefined>) {
  return values.filter(Boolean).join(' ')
}

export type StatusBadgeTone = 'neutral' | 'info' | 'ok' | 'warning' | 'danger'
export type StatusBadgeIndicator = 'icon' | 'none' | 'dot'

export interface StatusBadgeProps extends HTMLAttributes<HTMLSpanElement> {
  tone?: StatusBadgeTone
  indicator?: StatusBadgeIndicator
  /** Severe blocking state: allows a borderless very soft danger tint. */
  blocker?: boolean
  children: ReactNode
}

function StatusBadgeGlyph({ tone, indicator }: { tone: StatusBadgeTone; indicator: StatusBadgeIndicator }) {
  if (indicator === 'none') return null
  if (indicator === 'dot') return <span aria-hidden="true" className="trada-status-badge__dot" />
  if (tone === 'ok') return <Check aria-hidden="true" className="trada-status-badge__icon" size={13} strokeWidth={1.65} />
  if (tone === 'warning') return <AlertTriangle aria-hidden="true" className="trada-status-badge__icon" size={13} strokeWidth={1.55} />
  if (tone === 'danger') return <AlertCircle aria-hidden="true" className="trada-status-badge__icon" size={13} strokeWidth={1.55} />
  if (tone === 'info') return <Info aria-hidden="true" className="trada-status-badge__icon" size={13} strokeWidth={1.55} />
  return <Minus aria-hidden="true" className="trada-status-badge__icon" size={13} strokeWidth={1.55} />
}

export function StatusBadge({
  tone = 'neutral',
  indicator = 'icon',
  blocker = false,
  className,
  children,
  ...rest
}: StatusBadgeProps) {
  return (
    <span
      {...rest}
      className={classNames([
        'trada-status-badge',
        `trada-status-badge--${tone}`,
        blocker && 'trada-status-badge--blocker',
        className,
      ])}
      data-blocker={blocker ? 'true' : undefined}
      data-indicator={indicator}
      data-tone={tone}
    >
      <StatusBadgeGlyph indicator={indicator} tone={tone} />
      {children}
    </span>
  )
}

export type MicroStatusProps = StatusBadgeProps

/** Borderless zero-dot micro-symbol status indicator (v9 visual contract). */
export function MicroStatus(props: MicroStatusProps) {
  return <StatusBadge indicator="icon" {...props} />
}

export type InlineStatusState = 'idle' | 'saving' | 'saved' | 'error'

export interface InlineStatusProps extends HTMLAttributes<HTMLSpanElement> {
  status: InlineStatusState
  message?: ReactNode
  compact?: boolean
}

export function InlineStatus({
  status,
  message,
  compact = false,
  className,
  ...rest
}: InlineStatusProps) {
  const isError = status === 'error'
  return (
    <span
      {...rest}
      aria-live={isError ? 'assertive' : 'polite'}
      className={classNames([
        'trada-inline-status',
        `trada-inline-status--${status}`,
        compact && 'trada-inline-status--compact',
        className,
      ])}
      data-status={status}
      role={isError ? 'alert' : 'status'}
    >
      {status === 'saving' ? <LoaderCircle aria-hidden="true" className="trada-inline-status__icon trada-inline-status__spinner" size={13} /> : null}
      {status === 'saved' ? <Check aria-hidden="true" className="trada-inline-status__icon" size={13} /> : null}
      {status === 'error' ? <AlertCircle aria-hidden="true" className="trada-inline-status__icon" size={13} /> : null}
      {message ? <span>{message}</span> : null}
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

export type LoadingStateVariant = 'block' | 'page' | 'inline'

export interface LoadingStateProps {
  message?: ReactNode
  className?: string
  variant?: LoadingStateVariant
  delayMs?: number
}

const DEFAULT_LOADING_DELAY_MS = 200

export function LoadingState({
  message = '加载中…',
  className,
  variant = 'block',
  delayMs = DEFAULT_LOADING_DELAY_MS,
}: LoadingStateProps) {
  const effectiveDelayMs = Number.isFinite(delayMs) ? Math.max(0, Math.round(delayMs)) : DEFAULT_LOADING_DELAY_MS
  const style =
    effectiveDelayMs > 0 && effectiveDelayMs !== DEFAULT_LOADING_DELAY_MS
      ? ({ '--trada-loading-delay': `${effectiveDelayMs}ms` } as CSSProperties)
      : undefined

  return (
    <div
      aria-live="polite"
      className={classNames([
        'loading-state',
        variant !== 'block' && `loading-state--${variant}`,
        effectiveDelayMs === 0 && 'loading-state--immediate',
        className,
      ])}
      data-delay={String(effectiveDelayMs)}
      data-variant={variant}
      role="status"
      style={style}
    >
      <LoaderCircle
        aria-hidden="true"
        className="loading-state__spinner"
        size={variant === 'inline' ? 13 : 15}
      />
      <span className="loading-state__message">{message}</span>
    </div>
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

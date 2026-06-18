import type { ReactNode } from 'react'
import { ArrowLeftRight, ChevronDown, ChevronLeft, ChevronRight, LogOut } from 'lucide-react'
import type { TradaAppSwitchOption } from './appSwitch'
import { TRADA_THEME_OPTIONS, type ThemeMode } from './theme'
import { Button } from './controls'

export type AppSwitchMenuOption = TradaAppSwitchOption & { current: boolean }

/** 侧栏折叠按钮：所有桌面软件共用同一套 chevron 图标、class 和可访问标签。 */
export function SidebarCollapseButton({
  collapsed,
  collapseLabel = '收起导航',
  expandLabel = '展开导航',
  onToggle,
}: {
  collapsed: boolean
  collapseLabel?: string
  expandLabel?: string
  onToggle: () => void
}) {
  const label = collapsed ? expandLabel : collapseLabel

  return (
    <button
      aria-label={label}
      className="icon-button sidebar-collapse-button"
      title={label}
      type="button"
      onClick={onToggle}
    >
      {collapsed ? (
        <ChevronRight aria-hidden="true" size={16} />
      ) : (
        <ChevronLeft aria-hidden="true" size={16} />
      )}
    </button>
  )
}

/** Sidebar 软件切换菜单：FormDesk / Stoka / PassAuth 跳转。两个 app 共用一致的折叠菜单结构。 */
export function AppSwitchMenu({
  options,
  collapsed = false,
  label = '切换软件',
}: {
  options: readonly AppSwitchMenuOption[]
  collapsed?: boolean
  label?: string
}) {
  return (
    <details aria-hidden={collapsed ? 'true' : undefined} className="sidebar-app-switch">
      <summary className="sidebar-app-switch__summary">
        <span aria-hidden="true" className="sidebar-app-switch__icon">
          <ArrowLeftRight size={15} />
        </span>
        <span className="sidebar-app-switch__label">{label}</span>
        <ChevronDown aria-hidden="true" className="sidebar-app-switch__chevron" size={15} />
      </summary>
      <div className="sidebar-app-switch__menu">
        {options.map((option) => (
          <a
            aria-current={option.current ? 'page' : undefined}
            aria-label={`${option.label} ${option.description}`}
            className="sidebar-app-switch__option"
            href={option.href}
            key={option.key}
            onClick={option.current ? (event) => event.preventDefault() : undefined}
          >
            <span className="sidebar-app-switch__option-name">{option.label}</span>
            <span className="sidebar-app-switch__action">{option.description}</span>
          </a>
        ))}
      </div>
    </details>
  )
}

/** 账号级主题切换器（sage / blue / mono），两个 app 设置页共用。 */
export function ThemeChoiceGroup({
  theme,
  onThemeChange,
}: {
  theme: ThemeMode
  onThemeChange: (mode: ThemeMode) => void
}) {
  return (
    <div className="theme-choice-group" role="group" aria-label="主题">
      {TRADA_THEME_OPTIONS.map((option) => (
        <button
          key={option.mode}
          aria-pressed={theme === option.mode}
          className={theme === option.mode ? 'theme-choice theme-choice--active' : 'theme-choice'}
          type="button"
          onClick={() => onThemeChange(option.mode)}
        >
          <span aria-hidden="true" className={`theme-choice__swatch theme-choice__swatch--${option.mode}`} />
          <span>{option.label}</span>
        </button>
      ))}
    </div>
  )
}

/** 模拟账号（permission debug）时右下角的浮动提示条，两个 app 共用。 */
export function PermissionDebugFloatingNotice({
  title,
  subtitle,
  isExiting,
  exitLabel = '退出模拟并回到默认账号',
  exitingLabel = '正在退出模拟',
  onExit,
}: {
  title: ReactNode
  subtitle: ReactNode
  isExiting: boolean
  exitLabel?: string
  exitingLabel?: string
  onExit: () => void
}) {
  return (
    <aside aria-live="polite" className="permission-debug-floating">
      <div>
        <strong>{title}</strong>
        <span>{subtitle}</span>
      </div>
      <Button
        className="permission-debug-floating__exit"
        disabled={isExiting}
        icon={<LogOut aria-hidden="true" size={14} />}
        onClick={onExit}
      >
        <span>{isExiting ? exitingLabel : exitLabel}</span>
      </Button>
    </aside>
  )
}

import { useEffect, useMemo, useState } from 'react'
import { Compass } from 'lucide-react'
import { Button } from '@trada/ui/controls'
import { Drawer } from '@trada/ui/surfaces'
import {
  ALL_SANDBOX_MODULES,
  SANDBOX_DISPLAY_NAME,
  buildSandboxHref,
} from '../sandboxLinks'
import type { SandboxModuleKey, SandboxSourceApp, SandboxTopicId } from '../types'
import { TradeLineageSandbox } from './TradeLineageSandbox'

export interface SandboxEntryButtonProps {
  topic: SandboxTopicId
  sourceApp?: SandboxSourceApp
  isPlatformAdmin?: boolean
  authorizedApps?: ReadonlySet<SandboxModuleKey>
  label?: string
}

/**
 * 子应用顶栏就地规则演练入口：
 * - 点击后在本页右侧滑出宽幅 Drawer，不弹新标签页、不丢手头工作上下文；
 * - 抽屉内提供「全屏打开完整沙盘」次级入口并携带安全 `from` 来源以便原路返回；
 * - 按账号授权集合安全渲染工作区动作，严禁对无权限模块暴露 403 外链。
 */
export function SandboxEntryButton({
  topic,
  sourceApp,
  isPlatformAdmin = false,
  authorizedApps,
  label = SANDBOX_DISPLAY_NAME,
}: SandboxEntryButtonProps) {
  const [open, setOpen] = useState(false)
  const [activeTopic, setActiveTopic] = useState<SandboxTopicId>(topic)

  useEffect(() => {
    setActiveTopic(topic)
  }, [topic])

  const effectiveAuthorizedApps = useMemo<ReadonlySet<SandboxModuleKey>>(() => {
    if (authorizedApps) return authorizedApps
    if (isPlatformAdmin) return new Set<SandboxModuleKey>(ALL_SANDBOX_MODULES)
    if (sourceApp && sourceApp !== 'overview') {
      return new Set<SandboxModuleKey>([sourceApp])
    }
    return new Set<SandboxModuleKey>(['pacta'])
  }, [authorizedApps, isPlatformAdmin, sourceApp])

  return (
    <>
      <Button
        icon={<Compass size={14} aria-hidden="true" />}
        variant="secondary"
        onClick={() => {
          setActiveTopic(topic)
          setOpen(true)
        }}
      >
        {label}
      </Button>

      <Drawer
        open={open}
        onClose={() => setOpen(false)}
        title={SANDBOX_DISPLAY_NAME}
        titleIcon={<Compass size={16} aria-hidden="true" />}
        side="right"
        width={780}
      >
        <TradeLineageSandbox
          mode="drawer"
          topic={activeTopic}
          onTopicChange={setActiveTopic}
          fromSource={sourceApp ?? null}
          currentApp={sourceApp ?? null}
          authorizedApps={effectiveAuthorizedApps}
          onRequestClose={() => setOpen(false)}
          onOpenFullscreen={(nextTopic) => {
            const href = buildSandboxHref(nextTopic, { from: sourceApp ?? null })
            setOpen(false)
            window.location.assign(href)
          }}
        />
      </Drawer>
    </>
  )
}

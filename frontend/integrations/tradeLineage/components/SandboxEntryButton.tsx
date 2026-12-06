import { GitBranch } from 'lucide-react'
import { Button } from '@trada/ui/controls'
import { buildSandboxHref } from '../sandboxLinks'
import type { SandboxTopicId } from '../types'

export interface SandboxEntryButtonProps {
  topic: SandboxTopicId
  label?: string
}

/**
 * Lightweight secondary toolbar action that opens the Trade Lineage & Deduction
 * Sandbox directly on the matching topic without leaving the current workspace.
 */
export function SandboxEntryButton({
  topic,
  label = '扣减沙盘',
}: SandboxEntryButtonProps) {
  const href = buildSandboxHref(topic)
  return (
    <Button
      icon={<GitBranch size={14} aria-hidden="true" />}
      variant="secondary"
      onClick={() => {
        window.open(href, '_blank', 'noopener,noreferrer')
      }}
    >
      {label}
    </Button>
  )
}

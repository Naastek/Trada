import { Drawer } from '@trada/ui/surfaces'
import type { LineageAnchorTarget } from '../../lineageApi'
import { TradeLineageCanvas } from './TradeLineageCanvas'

export function TradeLineageDrawer({
  anchor,
  open,
  onClose,
}: {
  anchor: LineageAnchorTarget | null
  open: boolean
  onClose: () => void
}) {
  return (
    <Drawer
      open={open && Boolean(anchor)}
      title={anchor?.title ? `业财全链路透视 · ${anchor.title}` : '业财全链路透视'}
      width={960}
      onClose={onClose}
    >
      {anchor ? (
        <TradeLineageCanvas
          anchorType={anchor.anchorType}
          anchorId={anchor.anchorId}
          initialTitle={anchor.title}
        />
      ) : null}
    </Drawer>
  )
}

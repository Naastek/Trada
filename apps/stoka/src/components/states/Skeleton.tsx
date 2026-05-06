export function Skeleton({ label = '加载中' }: { label?: string }) {
  return <div className="state-box state-box--skeleton" aria-label={label} />
}

export function EmptyState({ title = '暂无数据' }: { title?: string }) {
  return <div className="state-box state-box--empty">{title}</div>
}

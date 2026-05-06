export function Message({ value }: { value: string }) {
  if (!value) return null
  return <p className={value.includes('失败') || value.includes('错误') ? 'inline-error' : 'inline-success'}>{value}</p>
}

// Both timestamps use the same business timezone; older dates stay visible.
export function dataFreshnessTime(value: Date): string {
  if (!Number.isFinite(value.getTime())) return '时间待确认'
  const options = { timeZone: 'Asia/Shanghai' } as const
  const date = value.toLocaleDateString('en-CA', options)
  const today = new Date().toLocaleDateString('en-CA', options)
  const time = value.toLocaleTimeString('en-GB', { ...options, hour: '2-digit', minute: '2-digit' })
  return date === today ? time : `${date} ${time}`
}

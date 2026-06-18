import { AccessDeniedScreen, PassAuthRedirectScreen } from '@trada/ui/authScreens'

export function PassAuthRedirectPage() {
  return <PassAuthRedirectScreen eyebrow="库存调度" module="stoka" />
}

export function AccessDeniedPage({ message }: { message: string }) {
  return <AccessDeniedScreen eyebrow="库存调度" heading="无权访问库存调度" message={message} />
}

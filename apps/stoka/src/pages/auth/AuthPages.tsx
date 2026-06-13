import { AccessDeniedScreen, PassAuthRedirectScreen } from '@trada/ui/authScreens'

export function PassAuthRedirectPage() {
  return <PassAuthRedirectScreen eyebrow="STOKA" module="stoka" />
}

export function AccessDeniedPage({ message }: { message: string }) {
  return <AccessDeniedScreen eyebrow="STOKA" heading="Stoka access denied" message={message} />
}

import { appBrandFor } from '@trada/ui/appSwitch'
import { AccessDeniedScreen, PassAuthRedirectScreen } from '@trada/ui/authScreens'

const STOKA_BRAND = appBrandFor('stoka')

export function PassAuthRedirectPage() {
  return <PassAuthRedirectScreen eyebrow={STOKA_BRAND.subtitle} module="stoka" />
}

export function AccessDeniedPage({ message }: { message: string }) {
  return <AccessDeniedScreen eyebrow={STOKA_BRAND.subtitle} heading={`无权访问${STOKA_BRAND.subtitle}`} message={message} />
}

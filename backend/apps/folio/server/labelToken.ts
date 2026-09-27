import { assertStrongProductionSecret, isProductionLikeEnvironment } from '@trada/shared/moduleAccess'

export function loadLabelToken(env: NodeJS.ProcessEnv) {
  const token = env.FOLIO_LABEL_TOKEN?.trim()
  const internalToken = env.TRADA_INTERNAL_TOKEN?.trim()
  if (token && internalToken && token === internalToken) {
    throw new Error('FOLIO_LABEL_TOKEN must be independent from TRADA_INTERNAL_TOKEN')
  }
  if (token && isProductionLikeEnvironment(env.NODE_ENV)) assertStrongProductionSecret('FOLIO_LABEL_TOKEN', token)
  return token
}

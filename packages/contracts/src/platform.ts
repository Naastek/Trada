/**
 * Platform/PassAuth API DTO placeholders.
 * Keep this file schema/type-only; shared auth persistence remains in backend/apps/platform.
 */
export type PlatformApiEnvelope<T> = {
  data: T
}

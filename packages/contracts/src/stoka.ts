/**
 * Stoka API DTO placeholders.
 * Stoka roles, inventory, shipment, operation logs, and business rules remain app-owned.
 */
export type StokaApiEnvelope<T> = {
  data: T
}

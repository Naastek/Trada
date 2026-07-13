import type { Queryable, TransactionCapable, TransactionClient } from './types.js'

type TransactionIdentity = {
  connect?: unknown
  release?: unknown
}

export function isTransactionClient(value: Queryable): value is TransactionClient {
  return typeof (value as Queryable & TransactionIdentity).release === 'function'
}

export function isTransactionCapablePool(value: Queryable): value is Queryable & TransactionCapable {
  const identity = value as Queryable & TransactionIdentity
  return typeof identity.connect === 'function' && typeof identity.release !== 'function'
}

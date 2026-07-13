import { Router, type Request, type RequestHandler } from 'express'

type MutationHandlerCompletion = {
  complete: () => Promise<void>
  markAborted: () => void
}

type MutationHandlerState = MutationHandlerCompletion & {
  activeHandlers: number
  completionPromise: Promise<void> | null
}

const mutationHandlerCompletions = new WeakMap<Request, MutationHandlerState>()
const mutationMethods = new Set(['post', 'put', 'patch', 'delete'])

export function registerMutationHandlerCompletion(
  request: Request,
  completion: MutationHandlerCompletion,
) {
  mutationHandlerCompletions.set(request, {
    ...completion,
    activeHandlers: 0,
    completionPromise: null,
  })
}

export function markMutationRequestAborted(request: Request) {
  mutationHandlerCompletions.get(request)?.markAborted()
}

export async function completeMutationRequest(request: Request) {
  const state = mutationHandlerCompletions.get(request)
  if (!state || state.activeHandlers > 0) return
  await startCompletion(request, state)
}

function startCompletion(request: Request, state: MutationHandlerState) {
  if (state.completionPromise) return state.completionPromise
  mutationHandlerCompletions.delete(request)
  state.completionPromise = Promise.resolve().then(state.complete)
  return state.completionPromise
}

function beginMutationHandler(request: Request) {
  const state = mutationHandlerCompletions.get(request)
  if (state) state.activeHandlers += 1
  return state
}

async function finishMutationHandler(request: Request, state: MutationHandlerState | undefined) {
  if (!state) return
  state.activeHandlers -= 1
  if (state.activeHandlers === 0) {
    await startCompletion(request, state)
  }
}

function wrapMutationHandler(handler: RequestHandler): RequestHandler {
  return async (request, response, next) => {
    const state = beginMutationHandler(request)
    try {
      await handler(request, response, next)
    } catch (error) {
      next(error)
    } finally {
      await finishMutationHandler(request, state)
    }
  }
}

function wrapLastHandler(value: unknown): { value: unknown; wrapped: boolean } {
  if (typeof value === 'function') {
    return { value: wrapMutationHandler(value as RequestHandler), wrapped: true }
  }
  if (!Array.isArray(value)) return { value, wrapped: false }
  const copy = [...value]
  for (let index = copy.length - 1; index >= 0; index -= 1) {
    const candidate = wrapLastHandler(copy[index])
    if (!candidate.wrapped) continue
    copy[index] = candidate.value
    return { value: copy, wrapped: true }
  }
  return { value, wrapped: false }
}

function wrapLastRegisteredHandler(args: unknown[]) {
  const copy = [...args]
  for (let index = copy.length - 1; index >= 1; index -= 1) {
    const candidate = wrapLastHandler(copy[index])
    if (!candidate.wrapped) continue
    copy[index] = candidate.value
    return copy
  }
  return copy
}

/**
 * Creates an Express router whose mutating routes signal completion only when
 * their terminal handler's returned promise has settled. Transport lifecycle
 * events are deliberately not used as a proxy for mutation completion.
 */
export function createMutationAwareRouter() {
  const router = Router()
  const mutableRouter = router as unknown as Record<string, (...args: unknown[]) => unknown>
  for (const method of mutationMethods) {
    const register = mutableRouter[method].bind(router)
    mutableRouter[method] = (...args: unknown[]) => register(...wrapLastRegisteredHandler(args))
  }
  return router
}

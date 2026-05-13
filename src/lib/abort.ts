/**
 * AbortController bound to the lifecycle of an HTTP request socket.
 *
 * The original JS duplicated this logic across chat/conversations/agent/rag
 * routes; centralizing it removes a footgun (forgetting to remove the
 * listener on the long-lived socket leaks listeners on Keep-Alive clients).
 */

import type { FastifyRequest } from 'fastify'

export interface AbortBinding {
  controller: AbortController
  cleanup: () => void
}

export function abortOnDisconnect(request: FastifyRequest): AbortBinding {
  const controller = new AbortController()
  const onClose = (): void => controller.abort()
  request.socket.once('close', onClose)
  const cleanup = (): void => {
    request.socket.removeListener('close', onClose)
  }
  return { controller, cleanup }
}

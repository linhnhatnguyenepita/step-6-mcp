/**
 * Typed SSE writer.
 *
 * Centralizes:
 *   - the SSE handshake headers (writeHead 200)
 *   - the `data: ...\n\n` framing
 *   - the discriminated `SseEvent` union — call sites can't emit malformed events
 */

import type { FastifyReply } from 'fastify'
import type { SseEvent } from '../types/sse.js'

export interface SseChannel {
  send(event: SseEvent): void
  end(): void
}

/**
 * Open an SSE channel on the raw socket. Bypasses the Fastify reply
 * lifecycle (as the original JS does) for true streaming with no buffering.
 */
export function openSse(reply: FastifyReply): SseChannel {
  reply.raw.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  })

  return {
    send(event: SseEvent): void {
      reply.raw.write(`data: ${JSON.stringify(event)}\n\n`)
    },
    end(): void {
      reply.raw.end()
    },
  }
}

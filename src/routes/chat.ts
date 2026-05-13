import type { FastifyInstance } from 'fastify'
import { env } from '../config/env.js'
import { openSse } from '../lib/sse.js'
import { abortOnDisconnect } from '../lib/abort.js'
import { parseOllamaStream } from '../lib/ollama-stream.js'

interface ChatBody {
  message: string
}

const chatBodySchema = {
  type: 'object',
  required: ['message'],
  properties: {
    message: { type: 'string', minLength: 1, maxLength: 4096 },
  },
  additionalProperties: false,
} as const

export async function chatRoute(app: FastifyInstance): Promise<void> {
  // ── Étape 1 : réponse complète ──────────────────────────────────────────
  app.post<{ Body: ChatBody }>(
    '/chat',
    {
      schema: {
        body: chatBodySchema,
        response: {
          200: {
            type: 'object',
            properties: { response: { type: 'string' } },
          },
        },
      },
    },
    async (request, reply) => {
      const { message } = request.body

      const res = await fetch(`${env.ollamaUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: env.ollamaModel,
          messages: [{ role: 'user', content: message }],
          stream: false,
        }),
      })

      if (!res.ok) {
        const text = await res.text()
        request.log.error({ status: res.status, body: text }, 'Ollama error')
        return reply.status(502).send({ error: 'Ollama request failed' })
      }

      const data = (await res.json()) as { message?: { content?: string } }
      return { response: data.message?.content ?? '' }
    }
  )

  // ── Étape 2 : streaming SSE ─────────────────────────────────────────────
  app.post<{ Body: ChatBody }>(
    '/chat/stream',
    { schema: { body: chatBodySchema } },
    async (request, reply) => {
      const { message } = request.body
      const { controller, cleanup } = abortOnDisconnect(request)

      const res = await fetch(`${env.ollamaUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          model: env.ollamaModel,
          messages: [{ role: 'user', content: message }],
          stream: true,
        }),
      })

      if (!res.ok) {
        cleanup()
        const text = await res.text()
        request.log.error({ status: res.status, body: text }, 'Ollama error')
        return reply.status(502).send({ error: 'Ollama request failed' })
      }

      const sse = openSse(reply)

      try {
        for await (const parsed of parseOllamaStream(res.body)) {
          const content = parsed.message?.content
          if (content) sse.send({ type: 'token', value: content })
          if (parsed.done) sse.send({ type: 'done' })
        }
      } catch (err) {
        if (err instanceof Error && err.name !== 'AbortError') {
          request.log.error(err, 'Streaming error')
          sse.send({ type: 'error', message: err.message })
        }
      } finally {
        cleanup()
        sse.end()
      }
    }
  )
}

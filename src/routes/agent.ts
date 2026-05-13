import type { FastifyInstance } from 'fastify'
import { toolDefinitions, executeTool } from '../tools/registry.js'
import { env } from '../config/env.js'
import { openSse } from '../lib/sse.js'
import { abortOnDisconnect } from '../lib/abort.js'
import { parseOllamaStream } from '../lib/ollama-stream.js'
import type { OllamaMessage, OllamaToolCall } from '../types/ollama.js'

const MAX_ITERATIONS = 5

interface AgentBody {
  message: string
}

const agentBodySchema = {
  type: 'object',
  required: ['message'],
  properties: {
    message: { type: 'string', minLength: 1, maxLength: 4096 },
  },
  additionalProperties: false,
} as const

export async function agentRoute(app: FastifyInstance): Promise<void> {
  /**
   * POST /chat/agent
   * Boucle agentique : LLM → tool → LLM → ... → réponse finale (SSE)
   */
  app.post<{ Body: AgentBody }>(
    '/chat/agent',
    { schema: { body: agentBodySchema } },
    async (request, reply) => {
      const { message } = request.body

      // Historique de la conversation
      const messages: OllamaMessage[] = [{ role: 'user', content: message }]

      const sse = openSse(reply)
      const { controller, cleanup } = abortOnDisconnect(request)

      try {
        for (let iteration = 0; iteration < MAX_ITERATIONS; iteration++) {
          const res = await fetch(`${env.ollamaUrl}/api/chat`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: controller.signal,
            body: JSON.stringify({
              model: env.ollamaModel,
              messages,
              tools: toolDefinitions,
              stream: true,
            }),
          })

          if (!res.ok) {
            const text = await res.text()
            request.log.error({ status: res.status, body: text }, 'Ollama error')
            sse.send({ type: 'error', message: 'Ollama request failed' })
            break
          }

          // Collecte de la réponse complète (texte + éventuels tool_calls)
          let assistantContent = ''
          const toolCalls: OllamaToolCall[] = []

          for await (const parsed of parseOllamaStream(res.body)) {
            const content = parsed.message?.content
            if (content) {
              assistantContent += content
              sse.send({ type: 'token', value: content })
            }
            const calls = parsed.message?.tool_calls
            if (calls && calls.length > 0) {
              toolCalls.push(...calls)
            }
          }

          // Ajoute la réponse assistant à l'historique.
          // Note: under exactOptionalPropertyTypes we either include the
          // tool_calls property or omit it — never set to undefined.
          const assistantMessage: OllamaMessage =
            toolCalls.length > 0
              ? { role: 'assistant', content: assistantContent, tool_calls: toolCalls }
              : { role: 'assistant', content: assistantContent }
          messages.push(assistantMessage)

          // ── Pas de tool calls → réponse finale ──────────────────────────
          // Ollama met done=true même avec des tool_calls — on se base sur toolCalls.length
          if (toolCalls.length === 0) {
            sse.send({ type: 'done' })
            break
          }

          // ── Exécution des tools demandés par le LLM ──────────────────────
          for (const tc of toolCalls) {
            const name = tc.function.name
            const args = tc.function.arguments

            request.log.info({ name, args }, 'Tool call')
            sse.send({ type: 'tool_call', name, args })

            let result: unknown
            try {
              result = await executeTool(name, args)
            } catch (err) {
              const errMessage = err instanceof Error ? err.message : String(err)
              result = `Erreur: ${errMessage}`
              request.log.warn({ name, err: errMessage }, 'Tool error')
            }

            request.log.info({ name, result }, 'Tool result')
            sse.send({ type: 'tool_result', name, result })

            messages.push({ role: 'tool', content: String(result) })
          }
        }
      } catch (err) {
        if (err instanceof Error && err.name !== 'AbortError') {
          request.log.error(err, 'Agent error')
          sse.send({ type: 'error', message: err.message })
        }
      } finally {
        cleanup()
        sse.end()
      }
    }
  )
}

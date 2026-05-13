import type { FastifyInstance } from 'fastify'
import { env } from '../config/env.js'
import { openSse } from '../lib/sse.js'
import { abortOnDisconnect } from '../lib/abort.js'
import { parseOllamaStream } from '../lib/ollama-stream.js'
import type { MessageRole } from '../types/domain.js'

interface IdParams {
  id: number
}

interface MessageBody {
  message: string
}

const messageSchema = {
  $id: 'Message',
  type: 'object',
  properties: {
    id: { type: 'integer' },
    conversationId: { type: 'integer' },
    role: { type: 'string' },
    content: { type: 'string' },
    createdAt: { type: 'string' },
  },
} as const

const conversationSchema = {
  $id: 'Conversation',
  type: 'object',
  properties: {
    id: { type: 'integer' },
    title: { type: 'string' },
    createdAt: { type: 'string' },
    messageCount: { type: 'integer' },
  },
} as const

export async function conversationsRoute(app: FastifyInstance): Promise<void> {
  // Enregistrement des schémas réutilisables ($ref)
  app.addSchema(messageSchema)
  app.addSchema(conversationSchema)

  // POST /conversations — crée une nouvelle conversation
  app.post(
    '/conversations',
    { schema: { response: { 201: { $ref: 'Conversation#' } } } },
    async (_request, reply) => {
      const conv = app.stmts.createConv.get('Nouvelle conversation')
      return reply.status(201).send(conv)
    }
  )

  // GET /conversations — liste toutes les conversations
  app.get(
    '/conversations',
    {
      schema: {
        response: { 200: { type: 'array', items: { $ref: 'Conversation#' } } },
      },
    },
    async () => app.stmts.listConvs.all()
  )

  // GET /conversations/:id — détail + messages
  app.get<{ Params: IdParams }>(
    '/conversations/:id',
    {
      schema: {
        params: { type: 'object', properties: { id: { type: 'integer' } } },
        response: {
          200: {
            type: 'object',
            properties: {
              id: { type: 'integer' },
              title: { type: 'string' },
              createdAt: { type: 'string' },
              messages: { type: 'array', items: { $ref: 'Message#' } },
            },
          },
        },
      },
    },
    async (request, reply) => {
      const conv = app.stmts.getConv.get(request.params.id)
      if (!conv) return reply.notFound(`Conversation ${request.params.id} introuvable`)
      const messages = app.stmts.getMessages.all(conv.id)
      return { ...conv, messages }
    }
  )

  // DELETE /conversations/:id — supprime conversation et messages (CASCADE)
  app.delete<{ Params: IdParams }>(
    '/conversations/:id',
    { schema: { params: { type: 'object', properties: { id: { type: 'integer' } } } } },
    async (request, reply) => {
      const result = app.stmts.deleteConv.run(request.params.id)
      if (result.changes === 0)
        return reply.notFound(`Conversation ${request.params.id} introuvable`)
      return reply.status(204).send()
    }
  )

  // POST /conversations/:id/messages — message user + réponse assistant en SSE
  app.post<{ Params: IdParams; Body: MessageBody }>(
    '/conversations/:id/messages',
    {
      schema: {
        params: { type: 'object', properties: { id: { type: 'integer' } } },
        body: {
          type: 'object',
          required: ['message'],
          properties: {
            message: { type: 'string', minLength: 1, maxLength: 4096 },
          },
          additionalProperties: false,
        },
      },
    },
    async (request, reply) => {
      const convId = request.params.id
      const conv = app.stmts.getConv.get(convId)
      if (!conv) return reply.notFound(`Conversation ${convId} introuvable`)

      const { message } = request.body

      // Mise à jour du titre si c'est le premier message (tronqué à 60 chars)
      const history = app.stmts.getMessages.all(convId)
      if (history.length === 0) {
        app.db
          .prepare('UPDATE conversations SET title = ? WHERE id = ?')
          .run(message.slice(0, 60), convId)
      }

      // Sauvegarde du message utilisateur
      app.stmts.addMessage.get(convId, 'user', message)

      // Construction du contexte complet pour le LLM
      const updatedHistory = app.stmts.getMessages.all(convId)
      const ollamaMessages = updatedHistory.map((m) => ({
        role: m.role as MessageRole,
        content: m.content,
      }))

      const { controller, cleanup } = abortOnDisconnect(request)
      const res = await fetch(`${env.ollamaUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({ model: env.ollamaModel, messages: ollamaMessages, stream: true }),
      })

      if (!res.ok) {
        cleanup()
        const text = await res.text()
        request.log.error({ status: res.status, body: text }, 'Ollama error')
        return reply.status(502).send({ error: 'Ollama request failed' })
      }

      const sse = openSse(reply)
      let fullResponse = ''
      try {
        for await (const parsed of parseOllamaStream(res.body)) {
          const content = parsed.message?.content
          if (content) {
            fullResponse += content
            sse.send({ type: 'token', value: content })
          }
          if (parsed.done) {
            // Persiste la réponse complète de l'assistant
            app.stmts.addMessage.get(convId, 'assistant', fullResponse)
            sse.send({ type: 'done' })
          }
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

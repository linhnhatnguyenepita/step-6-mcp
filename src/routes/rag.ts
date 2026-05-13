import type { FastifyInstance } from 'fastify'
import { retrieve } from '../rag/retriever.js'
import { indexDocs } from '../rag/indexer.js'
import { env } from '../config/env.js'
import { openSse } from '../lib/sse.js'
import { abortOnDisconnect } from '../lib/abort.js'
import { parseOllamaStream } from '../lib/ollama-stream.js'

const RAG_SYSTEM_PROMPT = `Tu es un assistant qui répond UNIQUEMENT à partir du contexte ci-dessous.
Si le contexte ne contient pas la réponse, réponds exactement : "Je ne trouve pas l'information dans mes documents."
Cite tes sources entre crochets, format [fichier.md§section].`

interface SearchBody {
  query: string
  k?: number
}

interface ChatRagBody {
  message: string
}

export async function ragRoute(app: FastifyInstance): Promise<void> {
  // POST /rag/reindex — relance l'indexation complète
  app.post('/rag/reindex', async (request) => {
    request.log.info('RAG: réindexation manuelle déclenchée')
    const { files, chunks } = await indexDocs(app.db, app.stmts)
    return { indexed: true, files, chunks }
  })

  // POST /rag/search — recherche les K chunks les plus pertinents
  app.post<{ Body: SearchBody }>(
    '/rag/search',
    {
      schema: {
        body: {
          type: 'object',
          required: ['query'],
          properties: {
            query: { type: 'string', minLength: 1 },
            k: { type: 'integer', minimum: 1, maximum: 10, default: 4 },
          },
          additionalProperties: false,
        },
      },
    },
    async (request) => {
      const { query, k = 4 } = request.body
      const results = await retrieve(app.stmts, query, k)
      return results.map((r) => ({
        source: r.source,
        section: r.section,
        content: r.content,
        similarity: Math.round(r.similarity * 1000) / 1000,
      }))
    }
  )

  // POST /chat/rag — chat qui utilise le RAG + SSE
  app.post<{ Body: ChatRagBody }>(
    '/chat/rag',
    {
      schema: {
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
      const { message } = request.body

      // 1. Retrieve — cherche les chunks pertinents
      const chunks = await retrieve(app.stmts, message)

      if (chunks.length === 0) {
        const sse = openSse(reply)
        sse.send({
          type: 'token',
          value: "Je ne trouve pas l'information dans mes documents.",
        })
        sse.send({ type: 'done' })
        sse.end()
        return
      }

      // 2. Construit le contexte injecté dans le prompt système
      const contextBlock = chunks
        .map((c) => `[${c.source}§${c.section}]\n${c.content}`)
        .join('\n\n---\n\n')

      const systemMessage = `${RAG_SYSTEM_PROMPT}\n\nContexte :\n${contextBlock}`

      // 3. Generate — appelle le LLM avec le contexte
      const { controller, cleanup } = abortOnDisconnect(request)
      const res = await fetch(`${env.ollamaUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          model: env.ollamaModel,
          messages: [
            { role: 'system', content: systemMessage },
            { role: 'user', content: message },
          ],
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

      // Envoie d'abord les sources utilisées
      sse.send({
        type: 'sources',
        sources: chunks.map((c) => ({
          source: c.source,
          section: c.section,
          similarity: Math.round(c.similarity * 1000) / 1000,
        })),
      })

      try {
        for await (const parsed of parseOllamaStream(res.body)) {
          const content = parsed.message?.content
          if (content) sse.send({ type: 'token', value: content })
          if (parsed.done) sse.send({ type: 'done' })
        }
      } catch (err) {
        if (err instanceof Error && err.name !== 'AbortError') {
          request.log.error(err, 'RAG streaming error')
          sse.send({ type: 'error', message: err.message })
        }
      } finally {
        cleanup()
        sse.end()
      }
    }
  )
}

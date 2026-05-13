/**
 * Ollama wire types — Typebox schemas for the JSON shapes we exchange with
 * the local Ollama HTTP API. The streaming endpoints emit NDJSON; each line
 * conforms to OllamaChatStreamChunkSchema.
 *
 * Typebox is used here (not plain interfaces) because these are EXTERNAL
 * boundaries — the data is untrusted JSON over the wire and the project
 * convention is "validate at boundaries, trust internally".
 */

import { Type, type Static } from '@sinclair/typebox'

/** A single message in an Ollama /api/chat exchange. */
export const OllamaMessageSchema = Type.Object({
  role: Type.Union([
    Type.Literal('user'),
    Type.Literal('assistant'),
    Type.Literal('system'),
    Type.Literal('tool'),
  ]),
  content: Type.String(),
  tool_calls: Type.Optional(
    Type.Array(
      Type.Object({
        function: Type.Object({
          name: Type.String(),
          arguments: Type.Record(Type.String(), Type.Unknown()),
        }),
      })
    )
  ),
})
export type OllamaMessage = Static<typeof OllamaMessageSchema>

export const OllamaToolCallSchema = Type.Object({
  function: Type.Object({
    name: Type.String(),
    arguments: Type.Record(Type.String(), Type.Unknown()),
  }),
})
export type OllamaToolCall = Static<typeof OllamaToolCallSchema>

/** One NDJSON frame from /api/chat (stream: true OR stream: false). */
export const OllamaChatStreamChunkSchema = Type.Object({
  model: Type.Optional(Type.String()),
  created_at: Type.Optional(Type.String()),
  message: Type.Optional(
    Type.Object({
      role: Type.Optional(Type.String()),
      content: Type.Optional(Type.String()),
      tool_calls: Type.Optional(Type.Array(OllamaToolCallSchema)),
    })
  ),
  done: Type.Optional(Type.Boolean()),
})
export type OllamaChatStreamChunk = Static<typeof OllamaChatStreamChunkSchema>

/** Response shape of /api/embeddings. */
export const OllamaEmbeddingResponseSchema = Type.Object({
  embedding: Type.Array(Type.Number()),
})
export type OllamaEmbeddingResponse = Static<typeof OllamaEmbeddingResponseSchema>

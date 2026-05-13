/**
 * Typed NDJSON parser for Ollama streaming responses.
 *
 * The fetch Response body is an async iterable of Uint8Array (web stream).
 * Each chunk may contain multiple newline-separated JSON objects. This
 * helper yields parsed `OllamaChatStreamChunk` values, isolating the
 * boundary parsing in one place rather than duplicating it across every
 * streaming route.
 *
 * Note: we deliberately don't run the Typebox validator on every line —
 * the schema is descriptive (every field is optional). The yield type
 * encodes our trust model; a malformed Ollama frame manifests as missing
 * fields, which downstream code already handles.
 */

import type { OllamaChatStreamChunk } from '../types/ollama.js'

/** Convert a fetch Response body into a stream of parsed Ollama frames. */
export async function* parseOllamaStream(
  body: ReadableStream<Uint8Array> | NodeJS.ReadableStream | null
): AsyncGenerator<OllamaChatStreamChunk, void, void> {
  if (body == null) return

  // Both web streams and Node streams are async-iterable in modern Node,
  // so we can iterate uniformly. The cast is safe under DOM/Node ambient types.
  const iterable = body as AsyncIterable<Uint8Array>

  let buffer = ''
  for await (const chunk of iterable) {
    buffer += Buffer.from(chunk).toString('utf8')

    // Process complete lines; keep the trailing partial line in the buffer.
    let newlineIdx: number
    while ((newlineIdx = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, newlineIdx).trim()
      buffer = buffer.slice(newlineIdx + 1)
      if (line.length === 0) continue
      try {
        yield JSON.parse(line) as OllamaChatStreamChunk
      } catch {
        // Skip malformed lines — Ollama can emit partial frames at boundaries
        // in some upstream versions. The original code threw here.
      }
    }
  }

  // Drain any remaining content (last line without trailing newline)
  const tail = buffer.trim()
  if (tail.length > 0) {
    try {
      yield JSON.parse(tail) as OllamaChatStreamChunk
    } catch {
      // Same as above — silent skip on malformed tail.
    }
  }
}

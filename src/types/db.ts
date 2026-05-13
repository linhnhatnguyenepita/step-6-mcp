/**
 * Typed wrapper around the set of prepared statements decorated onto the
 * Fastify instance by the db plugin. Each statement carries its row/param
 * types so call sites get full inference (no more `app.stmts.foo.get(id): any`).
 */

import type { Statement } from 'better-sqlite3'
import type {
  ConversationRow,
  ConversationListRow,
  MessageRow,
  ChunkRow,
} from './domain.js'

/**
 * Prepared statements registered on `app.stmts`.
 *
 * The two type parameters of `Statement<Params, Result>` are:
 *   - Params: tuple of bind values (positional `?` parameters)
 *   - Result: row shape returned by `.get()` / `.all()`
 *
 * `.run()` always returns `RunResult` and ignores the Result generic — that
 * is the better-sqlite3 contract, so the Result type for INSERT-without-
 * RETURNING is irrelevant.
 */
export interface PreparedStatements {
  // Conversations
  createConv: Statement<[string], ConversationRow>
  listConvs: Statement<[], ConversationListRow>
  getConv: Statement<[number], ConversationRow>
  deleteConv: Statement<[number], unknown>

  // Messages
  getMessages: Statement<[number], MessageRow>
  addMessage: Statement<[number, string, string], MessageRow>

  // RAG
  insertChunk: Statement<[string, string, number, string, string], unknown>
  getAllChunks: Statement<[], ChunkRow>
  countChunks: Statement<[], { count: number }>
}

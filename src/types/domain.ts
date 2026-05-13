/**
 * Domain entities — persisted shapes returned by SQLite prepared statements.
 *
 * These are the row shapes the DB layer hands back. They are deliberately
 * plain `interface`s (not Typebox) because they are produced by `better-sqlite3`
 * via `.get()` / `.all()` and we trust the DB schema as the source of truth —
 * no runtime validation is needed when reading our own DB.
 */

export type MessageRole = 'user' | 'assistant' | 'system'

export interface ConversationRow {
  id: number
  title: string
  createdAt: string
}

export interface ConversationListRow extends ConversationRow {
  messageCount: number
}

export interface MessageRow {
  id: number
  conversationId: number
  role: MessageRole
  content: string
  createdAt: string
}

/** A document chunk as stored in SQLite (embedding is a JSON-encoded number[]). */
export interface ChunkRow {
  id: number
  source: string
  section: string
  position: number
  content: string
  embedding: string
}

/** A chunk in the indexing pipeline (before persistence — no id, no embedding string). */
export interface ChunkInput {
  source: string
  section: string
  position: number
  content: string
}

/** A chunk after retrieval — embedding parsed back to a number array. */
export interface RetrievedChunk {
  id: number
  source: string
  section: string
  position: number
  content: string
  similarity: number
}

/** A chunk used by the MCP standalone retriever (in-memory, embedding kept as float[]). */
export interface InMemoryChunk extends ChunkInput {
  embedding: number[]
}

/** Result of an indexing run. */
export interface IndexResult {
  files: number
  chunks: number
}

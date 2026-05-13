import { getEmbedding } from './indexer.js'
import type { PreparedStatements } from '../types/db.js'
import type { RetrievedChunk } from '../types/domain.js'

const MIN_SIMILARITY = 0.65

/** Similarité cosinus entre deux vecteurs. */
function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  let dot = 0
  let normA = 0
  let normB = 0
  const len = Math.min(a.length, b.length)
  for (let i = 0; i < len; i++) {
    const ai = a[i] ?? 0
    const bi = b[i] ?? 0
    dot += ai * bi
    normA += ai * ai
    normB += bi * bi
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB)
  return denom === 0 ? 0 : dot / denom
}

/** Retrouve les K chunks les plus pertinents pour une query. */
export async function retrieve(
  stmts: PreparedStatements,
  query: string,
  k = 4
): Promise<RetrievedChunk[]> {
  const queryEmbedding = await getEmbedding(query)

  // Récupère tous les chunks avec leurs embeddings
  const chunks = stmts.getAllChunks.all()

  // Calcule la similarité cosinus pour chaque chunk
  const ranked = chunks
    .map((chunk): RetrievedChunk => {
      const embedding = JSON.parse(chunk.embedding) as number[]
      const similarity = cosineSimilarity(queryEmbedding, embedding)
      return {
        id: chunk.id,
        source: chunk.source,
        section: chunk.section,
        position: chunk.position,
        content: chunk.content,
        similarity,
      }
    })
    .filter((c) => c.similarity >= MIN_SIMILARITY)
    .sort((a, b) => b.similarity - a.similarity)
    .slice(0, k)

  return ranked
}

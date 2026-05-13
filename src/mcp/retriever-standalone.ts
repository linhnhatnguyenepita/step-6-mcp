/**
 * Retriever standalone pour le serveur MCP.
 * Pas de SQLite partagé — on lit les fichiers à la volée et on calcule
 * les embeddings on-demand. Adapté pour un serveur MCP léger.
 */

import { readdir, readFile } from 'node:fs/promises'
import { join, extname } from 'node:path'
import { chunkMarkdown } from '../rag/chunker.js'
import { getEmbedding } from '../rag/indexer.js'
import type { InMemoryChunk } from '../types/domain.js'

const DOCS_DIR = join(process.cwd(), 'docs')
const MIN_SIMILARITY = 0.65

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

/** Cache en mémoire pour éviter de recalculer les embeddings à chaque appel */
let chunksCache: InMemoryChunk[] | null = null

async function loadChunks(): Promise<InMemoryChunk[]> {
  if (chunksCache) return chunksCache

  const files = await readdir(DOCS_DIR, { recursive: true })
  const markdownFiles = files.filter((f) => extname(f) === '.md')

  const allChunks: InMemoryChunk[] = []
  for (const file of markdownFiles) {
    const content = await readFile(join(DOCS_DIR, file), 'utf8')
    const chunks = chunkMarkdown(content, file)
    for (const chunk of chunks) {
      const embedding = await getEmbedding(chunk.content)
      allChunks.push({ ...chunk, embedding })
    }
  }

  chunksCache = allChunks
  return allChunks
}

export interface StandaloneSearchResult {
  source: string
  section: string
  content: string
  similarity: number
}

export async function cosineSimilaritySearch(
  query: string,
  k = 3
): Promise<StandaloneSearchResult[]> {
  const queryEmbedding = await getEmbedding(query)
  const chunks = await loadChunks()

  return chunks
    .map(
      (c): StandaloneSearchResult => ({
        source: c.source,
        section: c.section,
        content: c.content,
        similarity: Math.round(cosineSimilarity(queryEmbedding, c.embedding) * 1000) / 1000,
      })
    )
    .filter((c) => c.similarity >= MIN_SIMILARITY)
    .sort((a, b) => b.similarity - a.similarity)
    .slice(0, k)
}

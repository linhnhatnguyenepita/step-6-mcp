import { readFile, readdir } from 'node:fs/promises'
import { join, extname } from 'node:path'
import type { Database } from 'better-sqlite3'
import { chunkMarkdown } from './chunker.js'
import { env } from '../config/env.js'
import type { IndexResult } from '../types/domain.js'
import type { PreparedStatements } from '../types/db.js'

const DOCS_DIR = join(process.cwd(), 'docs')

/** Calcule l'embedding d'un texte via Ollama. */
export async function getEmbedding(text: string): Promise<number[]> {
  const res = await fetch(`${env.ollamaUrl}/api/embeddings`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: env.embedModel, prompt: text }),
  })
  if (!res.ok) throw new Error(`Ollama embeddings error: ${res.status}`)
  const data = (await res.json()) as { embedding?: number[] }
  if (!Array.isArray(data.embedding)) {
    throw new Error('Ollama embeddings: malformed response (missing "embedding" array)')
  }
  return data.embedding
}

/** Scanne ./docs, chunke tous les .md et stocke leurs embeddings dans SQLite. */
export async function indexDocs(
  db: Database,
  stmts: PreparedStatements
): Promise<IndexResult> {
  const files = await readdir(DOCS_DIR, { recursive: true })
  const markdownFiles = files.filter((f) => extname(f) === '.md')

  let totalChunks = 0

  // Vide les chunks existants avant réindexation
  db.prepare('DELETE FROM chunks').run()

  for (const file of markdownFiles) {
    const fullPath = join(DOCS_DIR, file)
    const content = await readFile(fullPath, 'utf8')
    const chunks = chunkMarkdown(content, file)

    for (const chunk of chunks) {
      const embedding = await getEmbedding(chunk.content)
      stmts.insertChunk.run(
        chunk.source,
        chunk.section,
        chunk.position,
        chunk.content,
        // Stockage du vecteur sous forme de JSON pour sqlite-vec
        JSON.stringify(embedding)
      )
      totalChunks++
    }
  }

  return { files: markdownFiles.length, chunks: totalChunks }
}

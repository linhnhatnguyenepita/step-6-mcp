/**
 * Serveur MCP (Model Context Protocol)
 * Transport : stdio (stdin/stdout) — compatible Claude Desktop, Cursor, Cline…
 *
 * Expose :
 *   tools     → get_weather, calculator, get_datetime, read_local_file, search_docs
 *   resources → docs/* (fichiers Markdown du dossier ./docs)
 */

import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import {
  ListToolsRequestSchema,
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ReadResourceRequestSchema,
} from '@modelcontextprotocol/sdk/types.js'
import { readdir, readFile } from 'node:fs/promises'
import { join, extname } from 'node:path'

// On réutilise le registre de tools et le retriever de l'app principale
import { executeTool } from '../tools/registry.js'
import { cosineSimilaritySearch } from './retriever-standalone.js'

const DOCS_DIR = join(process.cwd(), 'docs')

interface McpToolDefinition {
  name: string
  description: string
  inputSchema: {
    type: 'object'
    required?: readonly string[]
    properties: Record<string, { type: string; description?: string; default?: unknown }>
  }
}

// ── Définitions des tools exposés au client MCP ──────────────────────────────
const MCP_TOOLS: readonly McpToolDefinition[] = [
  {
    name: 'get_weather',
    description: 'Retourne la météo actuelle pour une ville.',
    inputSchema: {
      type: 'object',
      required: ['city'],
      properties: { city: { type: 'string', description: 'Nom de la ville' } },
    },
  },
  {
    name: 'calculator',
    description: 'Évalue une expression mathématique.',
    inputSchema: {
      type: 'object',
      required: ['expression'],
      properties: { expression: { type: 'string', description: 'Expression à calculer' } },
    },
  },
  {
    name: 'get_datetime',
    description: "Retourne la date et l'heure actuelle.",
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'read_local_file',
    description: 'Lit un fichier dans le dossier ./docs.',
    inputSchema: {
      type: 'object',
      required: ['filename'],
      properties: { filename: { type: 'string', description: 'Nom du fichier dans ./docs' } },
    },
  },
  {
    name: 'search_docs',
    description:
      'Recherche les passages les plus pertinents dans la documentation Markdown.',
    inputSchema: {
      type: 'object',
      required: ['query'],
      properties: {
        query: { type: 'string', description: 'Question ou sujet à rechercher' },
        k: { type: 'number', description: 'Nombre de résultats (défaut: 3)', default: 3 },
      },
    },
  },
] as const

// ── Création du serveur MCP ───────────────────────────────────────────────────
const server = new Server(
  { name: 'mongpt', version: '1.0.0' },
  { capabilities: { tools: {}, resources: {} } }
)

// ── Handler : liste des tools ─────────────────────────────────────────────────
server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: MCP_TOOLS }))

// ── Handler : appel d'un tool ─────────────────────────────────────────────────
server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params
  const safeArgs: Record<string, unknown> = (args ?? {}) as Record<string, unknown>

  process.stderr.write(`[MCP] tool_call: ${name} ${JSON.stringify(safeArgs)}\n`)

  try {
    let result: unknown

    if (name === 'search_docs') {
      const query = typeof safeArgs.query === 'string' ? safeArgs.query : ''
      const k = typeof safeArgs.k === 'number' ? safeArgs.k : 3
      result = await searchDocs(query, k)
    } else {
      result = await executeTool(name, safeArgs)
    }

    process.stderr.write(`[MCP] tool_result: ${String(result).slice(0, 100)}\n`)

    return {
      content: [{ type: 'text', text: String(result) }],
      isError: false,
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    process.stderr.write(`[MCP] tool_error: ${message}\n`)
    return {
      content: [{ type: 'text', text: `Erreur: ${message}` }],
      isError: true,
    }
  }
})

// ── Handler : liste des resources ────────────────────────────────────────────
server.setRequestHandler(ListResourcesRequestSchema, async () => {
  const files = await readdir(DOCS_DIR, { recursive: true })
  const resources = files
    .filter((f) => extname(f) === '.md')
    .map((f) => ({
      uri: `docs://${f}`,
      name: f,
      description: `Document Markdown: ${f}`,
      mimeType: 'text/markdown',
    }))
  return { resources }
})

// ── Handler : lecture d'une resource ─────────────────────────────────────────
server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
  const uri = request.params.uri
  // uri = "docs://filename.md"
  const filename = uri.replace('docs://', '')
  const content = await readFile(join(DOCS_DIR, filename), 'utf8')
  return {
    contents: [
      {
        uri,
        mimeType: 'text/markdown',
        text: content,
      },
    ],
  }
})

// ── Tool search_docs : RAG sans base de données ───────────────────────────────
async function searchDocs(query: string, k: number): Promise<string> {
  const results = await cosineSimilaritySearch(query, k)
  if (results.length === 0) return 'Aucun document pertinent trouvé.'
  return results
    .map((r) => `[${r.source}§${r.section}] (similarité: ${r.similarity})\n${r.content}`)
    .join('\n\n---\n\n')
}

// ── Démarrage ─────────────────────────────────────────────────────────────────
const transport = new StdioServerTransport()
await server.connect(transport)

// Les logs MCP vont sur stderr pour ne pas polluer le canal JSON-RPC (stdout)
process.stderr.write('[MCP] Serveur mongpt démarré — en attente sur stdin\n')

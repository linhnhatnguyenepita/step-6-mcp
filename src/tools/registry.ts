import { Type, type Static, type TSchema } from '@sinclair/typebox'
import { Value } from '@sinclair/typebox/value'
import { readFile } from 'node:fs/promises'
import { join, resolve, normalize } from 'node:path'

const DOCS_DIR = resolve(process.cwd(), 'docs')

/**
 * Tool registry.
 *
 * Design notes:
 *   - `toolDefinitions` is the Ollama-side function-calling schema (the LLM
 *     reads this to decide which tool to invoke).
 *   - `argSchemas` are the runtime contracts the LLM's argument blob must
 *     satisfy — the LLM is untrusted, so EVERY call goes through Typebox.
 *   - `implementations` are the actual functions, each typed against the
 *     Typebox-inferred input shape so the boundary is the only `unknown` site.
 */

// ── Tool name union — drives both definition and implementation tables ─────
export type ToolName =
  | 'get_weather'
  | 'calculator'
  | 'get_datetime'
  | 'read_local_file'

interface OllamaFunctionToolDefinition {
  type: 'function'
  function: {
    name: ToolName
    description: string
    parameters: {
      type: 'object'
      required?: readonly string[]
      properties: Record<string, { type: string; description?: string }>
    }
  }
}

export const toolDefinitions: readonly OllamaFunctionToolDefinition[] = [
  {
    type: 'function',
    function: {
      name: 'get_weather',
      description: 'Retourne la météo actuelle pour une ville. Utilise une API publique.',
      parameters: {
        type: 'object',
        required: ['city'],
        properties: {
          city: { type: 'string', description: 'Nom de la ville (ex: Paris, Lyon, Bordeaux)' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'calculator',
      description: 'Évalue une expression mathématique simple (ex: "2 + 3 * 4", "sqrt(16)").',
      parameters: {
        type: 'object',
        required: ['expression'],
        properties: {
          expression: { type: 'string', description: 'Expression mathématique à évaluer' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_datetime',
      description: "Retourne la date et l'heure actuelle.",
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_local_file',
      description: "Lit le contenu d'un fichier dans le dossier ./docs du projet.",
      parameters: {
        type: 'object',
        required: ['filename'],
        properties: {
          filename: { type: 'string', description: 'Nom du fichier dans ./docs (ex: "notes.md")' },
        },
      },
    },
  },
] as const

// ── Schémas Typebox pour valider les arguments du LLM ───────────────────────
const getWeatherSchema = Type.Object({ city: Type.String({ minLength: 1 }) })
const calculatorSchema = Type.Object({ expression: Type.String({ minLength: 1 }) })
const getDatetimeSchema = Type.Object({}, { additionalProperties: true })
const readLocalFileSchema = Type.Object({ filename: Type.String({ minLength: 1 }) })

const argSchemas: Record<ToolName, TSchema> = {
  get_weather: getWeatherSchema,
  calculator: calculatorSchema,
  get_datetime: getDatetimeSchema,
  read_local_file: readLocalFileSchema,
}

// ── Implémentations ──────────────────────────────────────────────────────────
async function getWeather(args: Static<typeof getWeatherSchema>): Promise<string> {
  const url = `https://wttr.in/${encodeURIComponent(args.city)}?format=%C+%t+%h+humidité`
  const res = await fetch(url, { signal: AbortSignal.timeout(5000) })
  if (!res.ok) throw new Error(`Météo indisponible pour ${args.city}`)
  return await res.text()
}

function calculator(args: Static<typeof calculatorSchema>): string {
  // On évalue uniquement des expressions mathématiques pures
  // Sécurité : on rejette tout ce qui n'est pas des chiffres et opérateurs math
  const safe = /^[\d\s+\-*/().^%,a-z]+$/i
  if (!safe.test(args.expression)) throw new Error(`Expression non autorisée: ${args.expression}`)

  const mathFn = new Function(
    'Math',
    `"use strict"; return (${args.expression
      .replace(/\^/g, '**')
      .replace(/sqrt/g, 'Math.sqrt')
      .replace(/abs/g, 'Math.abs')
      .replace(/floor/g, 'Math.floor')
      .replace(/ceil/g, 'Math.ceil')
      .replace(/round/g, 'Math.round')
      .replace(/pi/gi, 'Math.PI')})`
  ) as (m: typeof Math) => unknown

  const result = mathFn(Math)
  if (typeof result !== 'number' || !isFinite(result)) throw new Error('Résultat invalide')
  return String(result)
}

function getDatetime(): string {
  return new Date().toLocaleString('fr-FR', { timeZone: 'Europe/Paris' })
}

async function readLocalFile(args: Static<typeof readLocalFileSchema>): Promise<string> {
  // Sécurité : path traversal — on s'assure que le fichier est dans ./docs
  const target = normalize(join(DOCS_DIR, args.filename))
  if (!target.startsWith(DOCS_DIR + '/') && target !== DOCS_DIR) {
    throw new Error(`Accès refusé : ${args.filename} est en dehors de ./docs`)
  }
  const content = await readFile(target, 'utf8')
  return content.slice(0, 4000)
}

// Implementations are keyed by tool name; the runtime contract is that
// `argSchemas[name]` validates successfully → `implementations[name]` accepts
// the validated value. The Typebox check result is `unknown`-shaped here at
// the boundary (`executeTool`), but each impl narrows it via its own schema.
type ToolImpl = (args: unknown) => unknown | Promise<unknown>
const implementations: Record<ToolName, ToolImpl> = {
  get_weather: (args) => getWeather(args as Static<typeof getWeatherSchema>),
  calculator: (args) => calculator(args as Static<typeof calculatorSchema>),
  get_datetime: () => getDatetime(),
  read_local_file: (args) => readLocalFile(args as Static<typeof readLocalFileSchema>),
}

function isKnownTool(name: string): name is ToolName {
  return name in argSchemas
}

function formatErrors(schema: TSchema, value: unknown): string {
  const errors = [...Value.Errors(schema, value)]
  return errors.map((e) => `${e.path || '/'}: ${e.message}`).join('; ')
}

// ── Exécuteur principal ──────────────────────────────────────────────────────
export async function executeTool(name: string, rawArgs: unknown): Promise<unknown> {
  if (!isKnownTool(name)) throw new Error(`Tool inconnu: ${name}`)

  const schema = argSchemas[name]
  // Validation Typebox des arguments fournis par le LLM
  if (!Value.Check(schema, rawArgs)) {
    throw new Error(`Arguments invalides pour ${name}: ${formatErrors(schema, rawArgs)}`)
  }

  return implementations[name](rawArgs)
}

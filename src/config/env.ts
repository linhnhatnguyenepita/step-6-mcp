/**
 * Environment configuration — typed, single source of truth.
 *
 * `noUncheckedIndexedAccess` would otherwise force a check at every
 * `process.env.X` read site; centralizing here means one cast (justified
 * because env vars are inherently `string | undefined` and we apply
 * explicit fallbacks).
 */

export const env = {
  port: Number(process.env.PORT ?? 3000),
  logLevel: process.env.LOG_LEVEL ?? 'info',
  nodeEnv: process.env.NODE_ENV ?? 'development',
  dbPath: process.env.DB_PATH, // resolved against cwd by caller
  ollamaUrl: process.env.OLLAMA_URL ?? 'http://localhost:11434',
  ollamaModel: process.env.OLLAMA_MODEL ?? 'llama3.2',
  embedModel: process.env.EMBED_MODEL ?? 'nomic-embed-text',
} as const

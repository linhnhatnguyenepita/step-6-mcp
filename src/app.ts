import Fastify, { type FastifyServerOptions } from 'fastify'
import sensible from '@fastify/sensible'
import { healthRoute } from './routes/health.js'
import { chatRoute } from './routes/chat.js'
import { conversationsRoute } from './routes/conversations.js'
import { agentRoute } from './routes/agent.js'
import { ragRoute } from './routes/rag.js'
import dbPlugin from './plugins/db.js'
import { env } from './config/env.js'

export async function buildApp(opts: Partial<FastifyServerOptions> = {}) {
  // Build the logger config conditionally to respect exactOptionalPropertyTypes —
  // pino-pretty `transport` must be either present-with-value or absent entirely,
  // never present-with-undefined.
  const logger =
    env.nodeEnv !== 'production'
      ? {
          level: env.logLevel,
          transport: {
            target: 'pino-pretty',
            options: { colorize: true, translateTime: 'HH:MM:ss' },
          },
        }
      : { level: env.logLevel }

  const app = Fastify({
    logger,
    ...opts,
  })

  // ── Plugins globaux ───────────────────────────────────────────────────────
  await app.register(sensible)
  await app.register(dbPlugin)

  // ── Routes ────────────────────────────────────────────────────────────────
  await app.register(healthRoute)
  await app.register(chatRoute)
  await app.register(conversationsRoute)
  await app.register(agentRoute)
  await app.register(ragRoute)

  return app
}

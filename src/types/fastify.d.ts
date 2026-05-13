/**
 * Fastify module augmentation — declares the `db` and `stmts` decorators
 * registered by `src/plugins/db.ts` so they are statically known on every
 * `FastifyInstance` throughout the app.
 *
 * Without this, accessing `app.db` / `app.stmts` would fail under
 * `strict` mode (and was silently `any` in the JS version).
 */

import type { Database } from 'better-sqlite3'
import type { PreparedStatements } from './db.js'

declare module 'fastify' {
  interface FastifyInstance {
    db: Database
    stmts: PreparedStatements
  }
}

// File needs to be a module for `declare module` to merge correctly.
export {}

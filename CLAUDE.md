# CLAUDE.md — nodeai2_step6_mcp

## Project Overview

A Node.js training project that combines a Fastify REST API, a local LLM (Ollama), a RAG (Retrieval-Augmented Generation) pipeline, and an MCP (Model Context Protocol) server. The name "step6_mcp" indicates it is the sixth step of a progressive course, adding an MCP server on top of the existing chat/RAG/agent stack.

## Tech Stack

| Dependency | Role |
|---|---|
| Node.js >= 24 (ESM) | Runtime — uses native `fetch`, `AsyncIterator` |
| Fastify 5 + @fastify/sensible | HTTP server, schema validation, error helpers |
| better-sqlite3 | Synchronous SQLite driver (WAL mode) |
| sqlite-vec | Vector extension (imported but embedding stored as JSON text) |
| @modelcontextprotocol/sdk 1.29 | MCP server (stdio transport) |
| Ollama (external, localhost:11434) | LLM inference + embeddings |
| gray-matter | Frontmatter parsing for Markdown docs |
| zod | Runtime argument validation for tools |
| pino-pretty | Pretty-printed dev logs |

Default models (overridable via env):
- `OLLAMA_MODEL=llama3.2` — chat / agent
- `EMBED_MODEL=nomic-embed-text` — embeddings

## Directory Structure

```
nodeai2_step6_mcp/
├── src/
│   ├── server.js              # Entrypoint: builds app, listens on PORT (default 3000)
│   ├── app.js                 # Fastify factory: registers plugins + all route modules
│   ├── plugins/
│   │   └── db.js              # SQLite plugin: schema init, prepared statements, auto-index on boot
│   ├── routes/
│   │   ├── health.js          # GET /health
│   │   ├── chat.js            # POST /chat, POST /chat/stream (SSE)
│   │   ├── conversations.js   # CRUD /conversations + POST /conversations/:id/messages (SSE)
│   │   ├── agent.js           # POST /chat/agent — agentic loop with tool calls (SSE)
│   │   └── rag.js             # POST /rag/reindex, POST /rag/search, POST /chat/rag (SSE)
│   ├── rag/
│   │   ├── chunker.js         # chunkMarkdown(): paragraph-based chunking with overlap (≈500 tok, 50 overlap)
│   │   ├── indexer.js         # indexDocs(): scans ./docs, embeds chunks, stores in SQLite
│   │   └── retriever.js       # retrieve(): cosine similarity search over SQLite chunks (threshold 0.65)
│   ├── tools/
│   │   └── registry.js        # Tool definitions + Zod validation + implementations (weather, calc, datetime, file)
│   └── mcp/
│       ├── server.js          # Standalone MCP server (stdio); exposes tools + docs/* resources
│       └── retriever-standalone.js  # In-memory RAG retriever for MCP (no shared SQLite)
├── docs/                      # Markdown knowledge base indexed by RAG
│   ├── fastify-guide.md
│   ├── node-history.md
│   └── paris.md
├── data.db                    # SQLite database (WAL mode, auto-created)
├── claude-desktop-config.json # Claude Desktop / Cursor MCP server registration snippet
└── package.json
```

## Architecture & Data Flow

### Fastify HTTP Server

```
HTTP request
  └─> src/server.js (listen)
      └─> src/app.js (buildApp)
          ├─> plugins/db.js     — decorates app.db, app.stmts; triggers indexDocs on first boot
          └─> routes/*.js       — each route module receives the Fastify instance
```

All routes access SQLite via `app.db` and `app.stmts` (prepared statements decorated onto the instance by `db.js`).

### Chat Modes

| Endpoint | Behaviour |
|---|---|
| `POST /chat` | Single request/response via Ollama, no persistence |
| `POST /chat/stream` | SSE stream from Ollama, no persistence |
| `POST /conversations/:id/messages` | Persists user + assistant messages; sends full conversation history to Ollama; SSE response |
| `POST /chat/rag` | RAG retrieve → inject context as system prompt → Ollama stream; SSE events include `sources` before tokens |
| `POST /chat/agent` | Agentic loop (max 5 iterations): Ollama → tool_calls? → execute → Ollama; SSE stream |

SSE event shape: `{ type: 'token'|'done'|'error'|'tool_call'|'tool_result'|'sources', ... }`

### RAG Pipeline

```
docs/*.md
  └─> chunker.js: split by paragraph, detect H1-H3 headings as section labels,
                  flush at ~500 tokens with 50-token overlap
      └─> indexer.js: getEmbedding() → POST /api/embeddings (Ollama)
          └─> SQLite chunks table (embedding stored as JSON string)

Query path (Fastify):
  retrieve(stmts, query, k)
    ├─> getEmbedding(query)
    ├─> load all chunks from SQLite
    ├─> cosine similarity per chunk
    ├─> filter >= 0.65
    └─> top-k sorted results

Query path (MCP standalone):
  cosineSimilaritySearch(query, k)
    └─> same logic, but reads docs files directly on first call,
        caches embedded chunks in module-level variable (process lifetime)
```

Auto-indexing: `db.js` `onReady` hook checks `COUNT(*) FROM chunks`; if 0, calls `indexDocs()`. Manual reindex via `POST /rag/reindex`.

### Agentic Loop (agent.js)

```
POST /chat/agent { message }
  └─> for iteration in [0..4]:
        Ollama /api/chat (stream: true, tools: toolDefinitions)
          ├─> collect tokens + tool_calls from NDJSON stream
          ├─> if no tool_calls → sendEvent(done), break
          └─> for each tool_call:
                executeTool(name, args)  // Zod-validated
                sendEvent(tool_call) + sendEvent(tool_result)
                push { role: 'tool', content: result } to messages
```

### MCP Server (standalone process)

Entry: `src/mcp/server.js` — runs via stdio, registered in Claude Desktop / Cursor via `claude-desktop-config.json`.

Capabilities:
- **Tools**: `get_weather`, `calculator`, `get_datetime`, `read_local_file`, `search_docs`
- **Resources**: all `docs/*.md` files exposed as `docs://filename.md` URIs

Tool implementations are shared with the Fastify app via `tools/registry.js`. `search_docs` uses `retriever-standalone.js` (no shared SQLite). Logs go to stderr to avoid polluting the JSON-RPC stdio channel.

## SQLite Schema

```sql
conversations (id PK, title TEXT, createdAt TEXT)
messages      (id PK, conversationId FK→conversations CASCADE, role CHECK('user'|'assistant'|'system'), content TEXT, createdAt TEXT)
chunks        (id PK, source TEXT, section TEXT, position INT, content TEXT, embedding TEXT)  -- embedding = JSON array
```

Pragmas: `journal_mode=WAL`, `foreign_keys=ON`.

## Tools Registry

Defined in `src/tools/registry.js`. Dual-format: Ollama function-calling format (`toolDefinitions`) for agent route, and MCP tool schema format (duplicated in `mcp/server.js`).

| Tool | Implementation |
|---|---|
| `get_weather` | `https://wttr.in/{city}?format=…` (no API key) |
| `calculator` | Regex-safe eval via `new Function('Math', ...)` |
| `get_datetime` | `new Date().toLocaleString('fr-FR', ...)` |
| `read_local_file` | Reads from `./docs` only; path-traversal guard; truncated to 4000 chars |

All args validated with Zod before execution.

## Running the Project

```bash
# Prerequisites: Node >= 24, Ollama running locally with llama3.2 and nomic-embed-text pulled

npm start       # Production: node src/server.js
npm run dev     # Dev with --watch (auto-restart on file changes)

# MCP server (stdio — started by Claude Desktop, not manually)
node src/mcp/server.js
```

Environment variables:
```
PORT           # HTTP port (default: 3000)
LOG_LEVEL      # Pino log level (default: info)
NODE_ENV       # Set to 'production' to disable pino-pretty
DB_PATH        # SQLite file path (default: ./data.db)
OLLAMA_URL     # Ollama base URL (default: http://localhost:11434)
OLLAMA_MODEL   # Chat model (default: llama3.2)
EMBED_MODEL    # Embedding model (default: nomic-embed-text)
```

## Key Conventions

- **ESM throughout** — `"type": "module"` in package.json; all imports use `.js` extensions.
- **Fastify plugin encapsulation** — `db.js` uses `fastify-plugin` (`fp()`) so decorators are visible across the whole app. Route modules do not use `fp()` — they stay encapsulated.
- **Prepared statements** — all SQLite queries prepared once at startup and stored on `app.stmts`.
- **SSE over raw socket** — streaming responses bypass Fastify's reply lifecycle by calling `reply.raw.writeHead()` / `reply.raw.write()` / `reply.raw.end()` directly. `X-Accel-Buffering: no` disables nginx buffering.
- **AbortController on client disconnect** — every streaming route sets up an abort signal tied to `request.socket` close event and removes the listener in a `finally` block.
- **Zod validation on tool args** — LLM output is untrusted; all tool arguments are validated before execution.
- **MCP retriever is intentionally stateless** — the standalone MCP server does not share the SQLite database; it re-embeds docs on first call and caches in memory for the process lifetime.
- **Docs as knowledge base** — `./docs/*.md` is the corpus for RAG. Adding `.md` files there and calling `POST /rag/reindex` (or restarting) updates the index.

<!-- gitnexus:start -->
# GitNexus — Code Intelligence

This project is indexed by GitNexus as **nodeai2_step6_mcp** (122 symbols, 187 relationships, 6 execution flows). Use the GitNexus MCP tools to understand code, assess impact, and navigate safely.

> If any GitNexus tool warns the index is stale, run `npx gitnexus analyze` in terminal first.

## Always Do

- **MUST run impact analysis before editing any symbol.** Before modifying a function, class, or method, run `gitnexus_impact({target: "symbolName", direction: "upstream"})` and report the blast radius (direct callers, affected processes, risk level) to the user.
- **MUST run `gitnexus_detect_changes()` before committing** to verify your changes only affect expected symbols and execution flows.
- **MUST warn the user** if impact analysis returns HIGH or CRITICAL risk before proceeding with edits.
- When exploring unfamiliar code, use `gitnexus_query({query: "concept"})` to find execution flows instead of grepping. It returns process-grouped results ranked by relevance.
- When you need full context on a specific symbol — callers, callees, which execution flows it participates in — use `gitnexus_context({name: "symbolName"})`.

## When Debugging

1. `gitnexus_query({query: "<error or symptom>"})` — find execution flows related to the issue
2. `gitnexus_context({name: "<suspect function>"})` — see all callers, callees, and process participation
3. `READ gitnexus://repo/nodeai2_step6_mcp/process/{processName}` — trace the full execution flow step by step
4. For regressions: `gitnexus_detect_changes({scope: "compare", base_ref: "main"})` — see what your branch changed

## When Refactoring

- **Renaming**: MUST use `gitnexus_rename({symbol_name: "old", new_name: "new", dry_run: true})` first. Review the preview — graph edits are safe, text_search edits need manual review. Then run with `dry_run: false`.
- **Extracting/Splitting**: MUST run `gitnexus_context({name: "target"})` to see all incoming/outgoing refs, then `gitnexus_impact({target: "target", direction: "upstream"})` to find all external callers before moving code.
- After any refactor: run `gitnexus_detect_changes({scope: "all"})` to verify only expected files changed.

## Never Do

- NEVER edit a function, class, or method without first running `gitnexus_impact` on it.
- NEVER ignore HIGH or CRITICAL risk warnings from impact analysis.
- NEVER rename symbols with find-and-replace — use `gitnexus_rename` which understands the call graph.
- NEVER commit changes without running `gitnexus_detect_changes()` to check affected scope.

## Tools Quick Reference

| Tool | When to use | Command |
|------|-------------|---------|
| `query` | Find code by concept | `gitnexus_query({query: "auth validation"})` |
| `context` | 360-degree view of one symbol | `gitnexus_context({name: "validateUser"})` |
| `impact` | Blast radius before editing | `gitnexus_impact({target: "X", direction: "upstream"})` |
| `detect_changes` | Pre-commit scope check | `gitnexus_detect_changes({scope: "staged"})` |
| `rename` | Safe multi-file rename | `gitnexus_rename({symbol_name: "old", new_name: "new", dry_run: true})` |
| `cypher` | Custom graph queries | `gitnexus_cypher({query: "MATCH ..."})` |

## Impact Risk Levels

| Depth | Meaning | Action |
|-------|---------|--------|
| d=1 | WILL BREAK — direct callers/importers | MUST update these |
| d=2 | LIKELY AFFECTED — indirect deps | Should test |
| d=3 | MAY NEED TESTING — transitive | Test if critical path |

## Resources

| Resource | Use for |
|----------|---------|
| `gitnexus://repo/nodeai2_step6_mcp/context` | Codebase overview, check index freshness |
| `gitnexus://repo/nodeai2_step6_mcp/clusters` | All functional areas |
| `gitnexus://repo/nodeai2_step6_mcp/processes` | All execution flows |
| `gitnexus://repo/nodeai2_step6_mcp/process/{name}` | Step-by-step execution trace |

## Self-Check Before Finishing

Before completing any code modification task, verify:
1. `gitnexus_impact` was run for all modified symbols
2. No HIGH/CRITICAL risk warnings were ignored
3. `gitnexus_detect_changes()` confirms changes match expected scope
4. All d=1 (WILL BREAK) dependents were updated

## Keeping the Index Fresh

After committing code changes, the GitNexus index becomes stale. Re-run analyze to update it:

```bash
npx gitnexus analyze
```

If the index previously included embeddings, preserve them by adding `--embeddings`:

```bash
npx gitnexus analyze --embeddings
```

To check whether embeddings exist, inspect `.gitnexus/meta.json` — the `stats.embeddings` field shows the count (0 means no embeddings). **Running analyze without `--embeddings` will delete any previously generated embeddings.**

> Claude Code users: A PostToolUse hook handles this automatically after `git commit` and `git merge`.

## CLI

| Task | Read this skill file |
|------|---------------------|
| Understand architecture / "How does X work?" | `.claude/skills/gitnexus/gitnexus-exploring/SKILL.md` |
| Blast radius / "What breaks if I change X?" | `.claude/skills/gitnexus/gitnexus-impact-analysis/SKILL.md` |
| Trace bugs / "Why is X failing?" | `.claude/skills/gitnexus/gitnexus-debugging/SKILL.md` |
| Rename / extract / split / refactor | `.claude/skills/gitnexus/gitnexus-refactoring/SKILL.md` |
| Tools, resources, schema reference | `.claude/skills/gitnexus/gitnexus-guide/SKILL.md` |
| Index, status, clean, wiki CLI commands | `.claude/skills/gitnexus/gitnexus-cli/SKILL.md` |

<!-- gitnexus:end -->

# API keys, `/api/v1` and MCP

Covers the public API, its keys, the MCP server and OAuth: `core/api-key/`, `core/mcp/`,
`core/oauth/`, `core/table-docs/`, `application/{api-key,mcp,oauth}/`, `web/http/{external,mcp,oauth}/`
in `packages/horizon-be/src`.

## API keys (#138)

- Several per account, each `read`, `read_write` or `app`, for all tables (`table_ids` null) or some.
- **Only a SHA-256 and a 6-character prefix are stored.** The key is shown once, when it's made.
- The bearer strategy puts the key's scope on the `Account` as `key_scope`. Every `/api/v1` call
  checks it: `get_file_id(user, table, op)`, and again for each table that `expand` reads.
- `key_refusal(scope, table, op)` in `api-key-rules.ts` is the one place for what a key may do. The
  operations are `read`, `describe` (columns only: **never a path that returns rows**, such as the
  sample row in `/openapi`), `add`, `change` and `webhooks`.
- Revoked keys are deleted after 7 days (#178). There is no `account.api_key` any more.

## App keys (#486)

- `access: 'app'` is for a shared app's public code. It has `read` and `add` per table, and **never
  updates, deletes or manages webhooks**.
- Any key may have `allowed_origins`; another `Origin`, or none, gets 403.

## Per-key limits and logs (#216)

- Starter and Pro only. `ApiKeyUsageGuard` runs after the bearer guard: an in-memory token bucket
  (429 with `Retry-After`) and a log of the last 100 calls per key. The log keeps the path
  **without its query string**.

## Per-table docs (#139)

- `core/table-docs/` builds a table's endpoints, snippets and OpenAPI spec from its columns.
- `api-smoke.mjs` runs the curl, fetch and Python snippets, and the homepage's `code-samples.js`
  (#551), so a changed snippet must still run.
- The app, the site and the docs show plain `fetch`, not an npm client (#551).
- `format=camelCase` and `snakeCase` keys come from pinned packages (`docs/DEPENDENCY_PINS.md`).

## MCP server (#305)

- `POST /mcp`: Streamable HTTP, stateless, JSON answers only. No MCP SDK: `core/mcp/mcp.ts` (pure)
  has the protocol, the tools and their argument checks; `mcp.service.ts` runs them.
- It uses the same bearer check, usage guard and onboarding tick as `/api/v1`. One tool call is one
  API call. Rows go through `WebFileService`'s `external_*` paths, so quota, locks, read-only, caps,
  webhooks and the audit log apply.
- **A table or view the key can't use reads as missing**, not as forbidden.
- `SCHEMA_TOOLS` (tables, folders, columns, app keys) need a `read_write` key for all tables.
- `update_columns` refuses a type change that would lose values unless `allow_empty`
  (`conversion_losses`). Over 10,000 rows it becomes a `COLUMN_UPDATE` job.
- A 4xx refusal becomes a tool error the agent can read.
- A new tool goes in `TOOLS`, `McpService.call`, `mcp.spec.ts` and `api-smoke.mjs`; add it to
  `SCHEMA_TOOLS` if it changes tables or columns.

## Connected apps: OAuth 2.1 (#328)

- The backend is its own authorization server, for claude.ai's and ChatGPT's connectors. Rules are
  in `core/oauth/oauth.ts`; the consent page is `/db/connect`.
- PKCE S256 only. Redirect URIs must match a registered one exactly (only a loopback address may use
  another port), and the `resource` is checked.
- Tokens are stored as SHA-256. Access lasts 1 hour, refresh 30 days; a refresh token works once.
  **A reused code or refresh token deletes the grant.**
- **An access token works on `/mcp` only** (`is_mcp_request`); `api_key_account` refuses it.
- A grant has access and tables like a key, at most 20 per account. `key_id` is 0, so it has no key
  log or key limit. The audit actor is `app`.

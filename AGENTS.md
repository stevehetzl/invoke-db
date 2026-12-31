# AGENTS.md

The rules for every coding agent in this repo (`CLAUDE.md` only imports this file). It holds what
applies to any change. **Each area's own rules are in `docs/<area>.md`: read that file before you
change or review the area** (see "Where things are"); its rules count as this file's. People should start with `README.md`. Project state is
in the owner's private notes (`~/dev/workspace/projects/invoke-db/`), which Actions can't see.

## What this is

InvokeDB (code name "horizon"), https://invokedb.com: a web app for building data tables that people
and AI agents query through an API and MCP. **It is live, with customers' data and Stripe billing.**
Two packages with **separate `node_modules`** (no npm workspaces):

- `packages/horizon-be`: NestJS 12, TypeORM 1.x (Postgres), the native `mongodb` driver, `ws`. Dev on
  :8001, websocket :9000.
- `packages/horizon-fe`: Vue 3, Vite, ag-grid, Element Plus. Dev on :8000, the public site at `/` and
  the app at `/db`.

`deploy/` is the production setup (one server, `docker compose`), and `examples/` has sample apps and
API clients. Local logins: `demo@invokedb.com` … `demo7@invokedb.com`, password `password`.

## Commands

Run from the repo root. Scripts load `.env` through `scripts/env.sh`.

```sh
npm install                  # root tools, then both packages
npm run dev                  # backend + frontend; run it in the background
npm run check                # what CI runs, minus the API smoke test
npm run db:setup             # create missing DBs + run pending migrations (safe)
npm run migration:create -- Name
npm --prefix packages/horizon-be run build | run lint | test       # test: Jest, src/**/*.spec.ts
npm --prefix packages/horizon-fe run build | run lint | run typecheck | test   # test: node:test
```

**Before a PR:** run the build, lint and tests of each package you changed (and the frontend's
typecheck), then the root prettier. Add a `*.spec.ts` or `*.test.mjs` next to new pure logic.

- Backend behaviour is checked by `scripts/api-smoke.mjs` (the `verify-backend` skill). CI's `smoke`
  job runs it on the PR. Add calls to it for new endpoints.
- `scripts/ui-smoke.mjs` is slow: **run it only when the user asks.** Don't check UI changes in a
  browser either (see "MCP servers").
- **Run smoke tests only against a throwaway stack** (`scripts/smoke-env.sh`), never the user's data
  or production. `e2e.yml` runs `ui-smoke.mjs` on production, so its steps must be safe there.

## Hard rules

- **The GitHub repo is public.** Never commit secrets, keys, tokens, customer data or real connection
  strings. Secret files (`.env`, `deploy/prod.env`, SSH keys) are gitignored; `scripts/secrets.sh`
  syncs their originals with Dropbox. Never add one to git, never weaken `.gitignore`, and never push
  `~/dev/invokedb-pre-scrub-*.bundle`.
- **Pushing to `main` deploys to production** once CI passes. Never push or merge code to `main`
  yourself unless the user asks.
- **`deploy/deploy.sh` touches the real server.** Run its server commands (`up`, `bootstrap`,
  `init-db`, `migrate`, `compose`) only when the user asks.
- **Destructive DB commands need the user's OK first:** `db:reset`, `db:demo`, `migration:revert`, and
  any `DROP` or `dropDatabase`. Local data is still the user's. For experiments use throwaway DBs
  (`HORIZON_ENV_FILE`, see `verify-backend`), and never run `db:reset` or `db:demo` with that file:
  they drop every `horizon*` database.
- **Never edit a migration that has shipped.** Add a new one (the `db-migration` skill).
- **No native (C/C++) npm packages:** anything with `node-gyp` fails to install here. Install the
  backend with `--omit=optional`.
- **Don't commit or push unless asked**, and branch first if on `main`. When the user asks you to work
  an issue, committing, pushing its branch and opening its PR are part of the job; merging isn't.
- **Changes reach `main` through pull requests**, with CI and the Claude review. Merge
  (`gh pr merge --merge`) only when the user says so. Never bypass the rule on `main`, except for
  docs-only changes.
- **Docs-only changes go straight to `main`, never through a PR.** If every file you changed is
  Markdown, run prettier, commit on `main` and `git push origin main` (`git pull --rebase` if it's
  rejected). It needs no issue and doesn't deploy. A mixed change needs a PR. In GitHub Actions the
  agent can't push to `main`, so there docs changes go in its PR.
- **Auto-merge:** a PR merges, and so deploys, by itself once CI passes and the review labels it
  `review-ok`. It waits for the user (`needs-owner`) if it touches `deploy/`, `.github/`, migrations or
  `*.env.example`, or has the `hold` label.
  - Add `hold` only when a PR can't deploy safely without the user: a `prod.env` change or a manual
    step on the server. Never because a change is large, risky-looking or visual, or for a follow-up
    (list it under "Follow-ups" and open an issue).
  - `gh pr merge <n> --merge --auto` doesn't wait for `review-ok`: only on the user's say-so.
- Give the user one step at a time: only the next thing they have to do, then wait.

## Rules for any backend change

A new route, write path or store of data must respect all of these. The file named has the detail.

- **Account scoping:** the caller's account comes from the session or API key, **never from the query
  or body**. Use `session_account_id(req.user)` in the app's routes and `api_key_account(req.user)` in
  `/api/v1` (`web/http/_auth/request-account.ts`). Check that every table, folder or other id in a
  request belongs to that account (`FileDirectoryService.assert_owned`, `WebFileService.validate`).
- **API keys work only on `/api/v1` and `/mcp`**, connected apps' tokens only on `/mcp`. Check the key's
  scope for each table (`key_refusal`). `docs/api.md`
- **Shared Mongo collections** (`tracking:*` without `acct_<id>` in the name) hold every account's
  documents: always filter on `account_id`. `docs/tables.md`
- **Writes go through `WebFileService` and `FileDirectoryService`**, which apply caps, webhooks, the
  audit log and live changes. What they leave to the caller: `docs/tables.md`
- **Read-only and locked accounts:** a path that adds or changes data calls `check_not_read_only`, and
  every new write, deletes too, `check_account_lock`. `docs/plans.md`
- **Idle deletion:** free accounts unused for 6 months are deleted. A new way to sign in goes through
  `SessionManager.create_session`, a new way to call the API through `update_req_count`.
- **Plan caps live only in `core/plan/plans.ts`.** Nothing else hard-codes a limit. `docs/plans.md`
- **Stripe state is re-read from Stripe**, never taken from the event or the browser. `docs/plans.md`
- **No-signup demo:** a feature that reaches outside a demo account or outlives it needs `NoDemoGuard`.
  `docs/demo.md`
- **Account deletion:** a new store of account data goes in `AccountDeletionService`'s lists and
  `api-smoke.mjs`'s `SHARED_TRACKING`. Only `AccountService.delete_account` cancels the Stripe
  subscription: never delete one that may pay another way. `docs/accounts.md`
- **Secrets we issue** (API keys, OAuth tokens, recovery codes) are stored as hashes and shown once.
  Never log or export them, or webhook secrets.
- **URLs from users:** refuse private addresses on the address connected to. `docs/integrations.md`
- **AI calls go through `AiSpend`**, and the model's output is checked like a stranger's input. Tests
  never call a model. `docs/ai.md`
- **Admin routes** use `AdminGuard`, and never show rows or impersonate. `docs/accounts.md`
- **Test-only settings** (`HORIZON_TEST_PLANS`, `HORIZON_WEBHOOK_TEST_HOSTS`, `STRIPE_API_BASE`) are set
  only by `smoke-env.sh`, never in production.

And the code itself:

- `src/web/http/*` controllers → `src/application/*` services → `src/core/*` managers, entities and
  pure rules. `@app/*` is `src/*`. `src/env.ts` lists every env var. Names are `snake_case`.
- One image runs four roles (`IS_HORIZON_BE`, `_PRC`, `_SB`, `_FS`), all in one process locally.
  Scheduled and background work runs only in the processor (`IS_HORIZON_PRC`).
- **TypeORM 1.x:** use `findOneBy`, `In(...)` and an injected `DataSource`. A `null` or `undefined` in a
  where clause throws, so check for missing input and **return early**.
- Decimal columns need `@Column({ type: 'decimal' })`, or TypeORM `parseInt`s them.
- Nest 12 is ESM-only and the backend is CommonJS (`require(esm)`). Jest can't do that, so
  `jest-esm-transform.js` compiles `@nestjs/*` for the tests.

## Where things are

Read the file before you change its area. A folder named here stands for the ones of that name in
`core/`, `application/` and `web/http/`.

- `docs/tables.md`: Rows, columns, queries, links, live changes: `web-file`, `file-directory`, `view`, `table-template`, `schema-diagram`
- `docs/api.md`: `/api/v1`, API keys, MCP, OAuth: `external`, `api-key`, `mcp`, `oauth`, `table-docs`
- `docs/plans.md`: Caps, read-only and idle accounts, Stripe: `plan`, `tracking`, `billing`
- `docs/accounts.md`: Sign-in, export, deletion, admin: `account*`, `auth`, `session`, `two-factor`, `email-verification`, `onboarding`, `audit`, `admin`
- `docs/ai.md`: Ask AI, AI rows, edits, cleanup and columns: `ai`, `ai-column`, and their dialogs in the grid
- `docs/integrations.md`: URL imports and webhooks: `core/url-import`, `core/webhook`
- `docs/demo.md`: The no-signup demo: `core/demo`, `application/demo`
- `docs/frontend.md`: Anything in `packages/horizon-fe`, the Docs topics, the changelog, screenshots
- `docs/pipeline.md`: `.github/workflows/`: the queue, review, repair, auto-merge
- `docs/OPERATIONS.md`: Outside services, alerts, the status page: `error-tracking`, `status`, `telegram`
- `docs/PRICING.md`: What the plans are and why
- `docs/DEPENDENCY_PINS.md`: Packages that only move by a rule: read it before upgrading one
- `deploy/README.md`: The server, deploys and backups
- `examples/README.md`: The example apps and API clients

In the frontend, whatever you change: use `APP_PATH` and colour tokens, never literals; register a new
`<el-*>` component in `main.js` or it renders as nothing; and **when a feature changes, update its Docs
topic** (`src/help/`).

## How work is tracked

All work is in **GitHub Issues** on `stevehetzl/invoke-db`, in priority order on the board
**InvokeDB** (https://github.com/users/stevehetzl/projects/1). There is no other task list. `gh project`
needs the `project` scope (`gh auth refresh -s project`, which the user runs).

1. **Every change has an issue**, except docs-only ones: an imperative title, context, scope and a
   "**Done when**" checklist. Labels: one type (`bug`, `enhancement`, `documentation`, `chore`,
   `security`), one or more `area:*` (`backend`, `frontend`, `deploy`, `ci`), and `you` when a person
   has to do it. It goes on the board by itself.
2. **What's next** is the top `Todo` item. If it's labelled `you`, give only its next step.
3. **Start:** set it to `In Progress` and branch from an up-to-date `main` as `<issue>-<short-slug>`.
4. **Stay in scope.** A bug or follow-up found on the way becomes a new issue; mention it in the PR.
5. **Finish:** run the checks, commit, push, and `gh pr create` with `Closes #<issue>` and how it was
   checked. The review checks the "Done when" items: tick the ones done and say plainly which aren't.
6. **Decisions** made along the way go in issue or PR comments.
7. **Clean up** merged local branches with `git fetch --prune` and `git branch -d`, after checking
   `gh pr list --head <branch> --state all`. Never `-D` without the user's OK, and keep any branch with
   an open PR.

### The cloud agent

The user labels an issue `agent`, and Claude works it in GitHub Actions and opens a PR. If that's you:

- You have no databases, no secrets and no production access, and you can't ask. CI's `smoke` job
  tests the PR.
- You can change `.github/workflows/` only on an issue labelled `workflows`; otherwise the push is
  refused.
- Out-of-scope findings become issues labelled `agent-found`: at most 3 a run, after checking for
  duplicates.

When you write an issue for the agent, put everything it needs in the body. Keep decisions, visual
checks and production work for a local session. A line starting `Changes .github/workflows/` gets it the
`workflows` label. How the queue, revise, repair and resolve work: `docs/pipeline.md`.

## Formatting

- Always the **root** prettier: 4-space indent, single quotes, no trailing commas, width 100 (80 in
  `horizon-fe`). A commit hook formats staged files.
- When you finish, run `node_modules/.bin/prettier --write <files you changed>` from the root. Don't
  reformat by hand. The email `.html` templates are left unformatted on purpose.

## Gotchas

- **Postgres.app** asks for a click on the first connection from a new app. If the backend fails after
  60 s with `failed to verify "trust" authentication`, ask the user to run `npm run dev` in their own
  terminal.
- `npm run db:demo` starts its own backend, so stop `npm run dev` first.
- Mailgun, Telegram, Stripe and AI are optional locally. Without keys, emails and support requests go
  to the backend log, and billing and AI are off.

## Skills

Playbooks in `.agents/skills/<name>/SKILL.md`, not registered with any tool. **Read the file before you
start one of these**, and follow it. Use `dev-stack` rather than any generic "run the app" behaviour.

| Skill             | Read it when you are about to…                                                        |
| ----------------- | ------------------------------------------------------------------------------------- |
| `dev-stack`       | start, restart, check or stop the app; read its logs; look at local Postgres or Mongo |
| `verify-backend`  | call a `horizon-be` change done                                                       |
| `verify-frontend` | run the UI smoke test or compare screenshots, **only when the user asks**             |
| `db-migration`    | add or change an entity or column, or write, run or revert a migration or seed data   |

## MCP servers

In `.mcp.json`; other tools need the entries copied to their own config.

- `playwright` drives Chrome on the local app. **Never use it, or any browser automation, to test or
  check your changes unless the user explicitly asks.** Build and lint, then let the user look. It
  saves snapshots as files in `.playwright-mcp/`.
- `mongodb` is **read-only** access to local Mongo. Use `connectionId: "preconfigured"`.
- Postgres has none: `PGHOST=127.0.0.1 PGUSER=postgres psql horizon`.

## Changing this file

Every agent reads this file before every job, so it is limited to 16 KB, which a test checks. Add here
only what would trip up the next agent **whatever it works on**. An area's detail goes in that area's
docs file, and only what the code doesn't show. When you add, look for something to take out.

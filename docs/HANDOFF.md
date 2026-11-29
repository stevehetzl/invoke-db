# InvokeDB: handoff

_Last updated 2026-11-29 (12:45 UTC)_

InvokeDB ("horizon") is an **agentic web database**, "the database for you and your AI agents":
tables people edit like a spreadsheet and code and AI agents use through an API and an MCP
server, live at `https://invokedb.com`. This file says where things stand and what a new session
must know.
Elsewhere:

- `AGENTS.md`: rules, conventions, gotchas (read first). `README.md`: commands.
- **The Project board "InvokeDB"** (https://github.com/users/stevehetzl/projects/1): all work,
  in priority order. "What's next" is the top `Todo` item (AGENTS.md, "How work is tracked").
- `docs/OPERATIONS.md`: every outside service and GitHub workflow, its secrets by name, who it
  alerts, how to check it. `deploy/README.md`: the server and deploys.
- `docs/INFRASTRUCTURE_PLAN.md`: the hosting direction (one server, keeping Mongo, a free tier
  then paid plans). `docs/PRICING.md`: tiers, limits, costs and their test plan (#137).
  `docs/GO_LIVE.md`: the owner's checklist for taking real money (the business, bank account,
  trademark and Stripe live mode).
  `docs/DEPENDENCY_PINS.md`: packages that only move by a rule. Feature ideas are issues on the
  board, not docs (`SAAS_PLAN.md`, `AI_IDEAS.md` and `CODE_REVIEW.md` were retired 2026-11-25).
- The GitHub wiki has an Infrastructure page with the diagrams from `docs/images/`; the docs in
  the repo stay the source of truth (agents and workflows read them).
- Git history and closed issues/PRs: everything done so far.

## The plan (decided 2026-11-27)

**Keep the SaaS route and get it working end to end, mainly as a portfolio piece.** If people
use it one day, great; a sale someday would be a bonus. What that means for the work:

- Rank work by whether it makes the product complete, polished and easy to show. Portfolio
  pieces left on the board (2026-11-28, in order): a deployed React example app with webhooks
  (#340), MCP OAuth for the claude.ai/ChatGPT connectors (#328), a demo video (#334). Shipped:
  the "how it's built" page (#341) and the no-signup demo workspace (#333, PR #360).
- **agent-evals** (started 2026-11-28): a second portfolio piece in its own public repo,
  `stevehetzl/agent-evals` (`~/dev/agent-evals`; its `AGENTS.md` and `README.md` are the
  details), with its own board, https://github.com/users/stevehetzl/projects/2. A Next.js 16 app
  for agent evaluation, tracing, LLM-as-a-judge, time to signal and an observability dashboard,
  storing its data in the owner's personal InvokeDB account. **Live at
  https://agent-evals-app.vercel.app.** Its work goes on its own board; gaps it finds in
  InvokeDB become issues here. No LICENSE yet (all rights reserved by default).
  - **Done 2026-11-28:** #1 tables (`lib/schema.mjs`, `scripts/setup-tables.mjs` through the
    MCP server), #2 the collector (`npm run collect`: every GitHub Actions job that ran Claude →
    `runs` + `spans`; every agent PR → `work_items` with time-to-signal timestamps; 530 runs,
    ~$486 so far), #3 the app (overview, runs, a run's trace as a waterfall; CI in its repo),
    #11 **projects** (owner's decision: a project = a GitHub repo with Claude Code in Actions,
    the project in the URL, `/p/<project>`; add one with `node scripts/projects.mjs add`;
    InvokeDB is the only one so far, more to come). Then, from the owner's look at the live
    site: each project page has a header (Projects / name, repo) with **Overview | Runs** tabs
    (the top nav is only Projects), and the selects draw their own spaced caret.
  - Since then #4, #5, #6, #15 and #27 shipped (below).
  - **Vercel:** the owner's **personal Hobby account**, reached only with **Continue with
    GitHub** (team slug `steve-cfd0`; project-pulse lives there too). Signing in by email, with
    either Gmail, lands on a different account, **Dirty Devices LLC** (Pro: otam, otam-v2);
    never connect GitHub to that one. `main` deploys to production, PRs get previews. The
    project's env holds a **read-only** key (`agent-evals-vercel`); the read-write key stays in
    `~/dev/agent-evals/.env.local` for the collector.
  - **The owner's InvokeDB account is internal** (no counted caps): set 2026-11-28 by a direct
    SQL update in production (`UPDATE account SET internal = true …`), because the admin area
    refuses every action on the admin's own account (by design, #277).
  - The owner said Claude may **merge its own agent-evals PRs** (not InvokeDB's).
- **agent-pipeline** (2026-11-28): `stevehetzl/agent-pipeline` (`~/dev/agent-pipeline`), board
  https://github.com/users/stevehetzl/projects/3. **`v1` tagged**: InvokeDB's nine agent
  workflows as reusable workflows (repo specifics are `with:` inputs), and
  `bin/new-project.mjs` + `.agents/skills/new-project/SKILL.md` to stand up a repo (tested on
  `stevehetzl/pipeline-sandbox`, a private throwaway repo + board 4 the owner can delete).
  **agent-evals runs on it** (`@v1`): its issues #22 and #15 went queue → implement → review
  (→ revise, resolve) → auto-merge with nobody touching them. **InvokeDB runs on it too** since
  #392 (merged 2026-11-28 ~17:00 UTC; agent-pipeline #4 closed, and a dozen InvokeDB agent
  issues have gone through on it since). Claude Code's auto-mode classifier won't let Claude merge an InvokeDB
  PR touching `.github/` or `deploy/`, or SSH to production: the owner runs those (`! …`).
  Everything harness-agnostic (owner's call): plain scripts plus
  `AGENTS.md`-listed playbooks, not Claude Code skills; not an MCP server for now. `v1` is a
  moving tag (agent-pipeline's AGENTS.md). Its `main` has a ruleset requiring its `test` check.
- **agent-evals since the pipeline:** the collector runs hourly in Actions (`collect.yml`, #6;
  secrets set, first run 17:10 UTC worked with the workflow token); escaped defects (#15)
  are on the Time to signal page (columns added with `setup-tables`; the first PRs become
  decidable 7 days after merge, ~2026-12-01); agent-evals is its own project in the dashboard.
  - **LLM judges shipped 2026-11-29** (#5, PR #28, merged by Claude): scope, Done when and
    code quality on **Claude Haiku 5.5 through the API** (owner's decision: an API key, not
    the subscription, so each judge is a fixed model + prompt + structured output). Key in
    agent-evals' `.env.local` and repo secret `ANTHROPIC_API_KEY`, from the Anthropic Console
    workspace **`agent-evals`, capped at $5/month** (the **InvokeDB** workspace, which may hold
    production's Ask AI key, was set back to $20; the org limit is $100). Backfill: 111 PRs,
    333 judgments, **$1.42**; the hourly Collect run judges up to 20 new PRs after collecting.
    An **Evals** tab per project. Details: agent-evals' `AGENTS.md`.
  - **Waiting on the owner: hand labels.** 15 InvokeDB PRs (#37 … #424) are in the `labels`
    table (3 rows each, one per judge): set `passed` to 1/0 in InvokeDB's grid; the Evals page
    then shows each judge's agreement.
  - **#27 shipped** (by the agent, PR #29): a glossary, tooltips, a line per page and `/about`
    (the Cost tooltip says it's the API-equivalent price, not the subscription's).
  - Found: **InvokeDB refuses string cells over 2,000 characters** (agent-evals fits its JSON
    under it; a possible InvokeDB issue if longer text cells are wanted).
  - Open there: #18 (Vercel E2E: needs `VERCEL_TOKEN`).
- **dash next (owner's request 2026-11-29):** give `stevehetzl/dash` (`~/dev/dash`, public) the
  same treatment: agent-pipeline via `bin/new-project.mjs` (playbook
  `agent-pipeline/.agents/skills/new-project/SKILL.md`), a board, then add it to agent-evals
  (`node scripts/projects.mjs add dash ...`), and fill its board with issues for the agents.
  **Decided:** its checks are **ESLint + `node --test`**, testing pure logic only, never the real
  integrations (Telegram, Google, Plaid, email, printing act on the owner's real accounts); CI
  runs `npm ci`, lint, tests. dash has no checks today, so the first issues add them. Agents get
  no dash secrets and nothing deploys automatically (the owner restarts pm2 on the Mac mini).
  Its secret files are gitignored and untracked (checked). Its `AGENTS.md` still names
  `stevehetz/dash`. Next: the playbook's remaining questions (Node version, never-do rules,
  review focus, held paths), then the dry run.
- **Profile README** (2026-11-29): `stevehetzl/stevehetzl` (`~/dev/stevehetzl`) shows on
  github.com/stevehetzl: InvokeDB, then agent-pipeline and agent-evals, then dash, the Roblox
  game and project-pulse. Owner's call: the GitHub Company field says "Ryan, LLC · InvokeDB"
  (not "InvokeDB, LLC" until the new LLC exists).
- **Billing stays built but off.** The LLC and the rest of `docs/GO_LIVE.md` wait **until
  someone actually asks to pay** (or a buyer, a partner or real users' important data shows up).
  A single-member LLC would be little upkeep (taxed on the owner's Schedule C, no K-1), so it can
  be filed within days when needed. Don't push the go-live steps unless the owner brings them up.
- **The LICENSE stays "all rights reserved"** (sole copyright keeps a sale clean; no outside
  contributions without an assignment).
- **Talked through and dropped** (don't reopen unless the owner does): open-sourcing or a
  self-hosted product (NocoDB, Baserow, Grist and Teable already do it, each with an official MCP
  server, as does Airtable); repositioning as a GitHub/agent-workflow product; an agent ops
  dashboard in InvokeDB (the board, Actions and Telegram already cover it); more link-column work
  (little value without lookups/rollups; the matching flow (#321) is confusing but stays as is).

## Where things stand (2026-11-29, 12:45 UTC)

Everything below is merged and deployed unless it says otherwise. Details:
`gh pr list --state merged`. **One open PR: #430** (#421, `/app` → `/db` in `deploy/README.md`
and the env examples): `review-ok`, CI green, `needs-owner` because it touches held paths;
merge it when you've had a look. The agent queue is otherwise empty.

- **Done 2026-11-29 (morning, MacBook session):**
  - **#426 fixed (PR #428):** scheduled `security-fix` runs failed after the account rename
    because a schedule runs as whoever last changed its `cron` line (the old `stevehetz`
    login). The cron lines of `security-fix`, `resolve` and `deps-update` were moved by a minute.
    A dispatched run passed; **check that the next scheduled security-fix run (hh:19 every 3
    hours) passes** (`gh run list -w security-fix.yml`).
  - **#427 (PR #429):** syntax highlighting in the Docs code blocks (lost when #412 folded the
    Api page into the Docs) and the table API dialog; the owner checked it in both themes.
  - #386 closed (fixed by `install-ci`). The MacBook's clones point at `stevehetzl/*`
    (`invokedb-examples-angular` and `webdb-demo` no longer exist on GitHub).
  - The old Api page's docs live at `/docs/api` (the `api` topic; `/app/api` redirects there).

- **Done 2026-11-28 (evening), all through the agent pipeline on agent-pipeline `@v1`:**
  - **Navigation redesign (owner's decision):** one shared header for the site and the app
    (`components/top-header`), logo → `/`, nav on the right: signed in **Database / Docs /
    Agents** + the account menu, signed out **Docs / Agents / Pricing** + Sign in / Sign up.
    **Help is now Docs at `/docs/:topic`** (one route for both; the Guide was merged into it
    first, #409/#411), and the old Api page is folded into the `api` topic (#412, PR #414).
    **The app moved from `/app` to `/db`** (#413, PR #422; `APP_PATH`, backend-built links,
    `/app/...` redirects keeping query and hash). Going to Docs from the app keeps the app alive
    with its open tabs (#418, PR #424: the E2E's `link_column` step caught it).
  - **Examples:** `examples/react-demo` → **`examples/react-example`**, live at
    https://examples.invokedb.com/react-example (#398, PR #416); `/react-demo/...` 301s there,
    and the InvokeDB webhook still posts to `/react-demo/webhook` (works; moving it is optional,
    PR #416's follow-up 5). **The Angular support desk** (#396, PR #410) is the same app at
    `/angular-example`, on the same server and data (checked: a change in one shows in the
    other's live feed). `examples/data` → **`examples/sample-data`** (#408, PR #417; it also
    renamed `deploy/react-example.Dockerfile.dockerignore`, which #416 missed). The MCP
    example is `examples/mcp-example` (#397).
  - **repair.yml kept "fixing" a real regression by changing the test** (#419, #420, #423,
    #425, all closed): when the E2E catches a product bug, close repair's test-only PR and
    file the product fix.
  - **The review ran out of turns** on a 56-file PR (40 max) and gave no verdict; a re-run
    worked. **Waiting on the owner's OK** (Claude Code's classifier blocked the issue/PR):
    `max_turns: 60` in `.github/workflows/review.yml`'s `with:`.
  - **Also waiting on the owner's OK:** `INVOKEDB_RAW_REF: ${{ github.event.pull_request.head.sha || github.sha }}`
    in `ci.yml`'s `smoke` job `env:` (PR #417's follow-up: the smoke scripts fetch repo files
    from raw.githubusercontent.com at that ref, `main` by default).
  - **Open:** #406 (retake the screenshots; the header changed most of them). (#426, #421 and
    #386: see 2026-11-29 above.)
  - The owner OK'd Claude merging the agent's `hold`/`needs-owner` PRs that evening; Claude Code's
    classifier still asks for a per-PR say-so on `deploy/`/`.github/` merges.

- **Done 2026-11-28 (~16:45–17:45 UTC):**
  - **Deploys broke after the account rename (#386)**: the server's installed `ci-deploy.sh`
    still named `stevehetz/invokedb`. The owner reran `deploy/deploy.sh install-ci`; CD works.
    **After any repo or account rename, rerun `install-ci`**, and change the `cron` line of
    every scheduled workflow that runs Claude: a schedule runs as whoever last changed its cron,
    and the old login fails claude-code-action's token exchange (#426, PR #428). Also point the
    local clones' remotes at the new name on each Mac (done on the MacBook 2026-11-29).
  - **#391 (#340) shipped: the React support desk is live at
    https://examples.invokedb.com/react-demo** (health `{"ok":true,"configured":true}`). DNS
    `examples` A → the droplet (DNS only); demo account `support-demo@invokedb.com` (internal,
    `@invokedb.com`); `REACT_DEMO_API_KEY`/`REACT_DEMO_WEBHOOK_SECRET` in `prod.env`. Checked: a
    status change shows in the live feed within a second (webhook → SSE). Its follow-ups:
    #388, #389, #390. CodeQL alert #23 (setup.mjs prints the key it makes, on purpose) is open;
    the owner may dismiss it as "won't fix".
- **Waiting on the owner (earlier):**
  - **Drop the saved forms in production** (`tracking:form` in the tracking DB) now that #368
    removed forms, as was done for dashboards. Not done yet.
  - Then the owner's board items: **#328** (`you`), **#334** (`you`), below.
- **Shipped 2026-11-28 (14:00–14:30 UTC):**
  - **#360** (#333): the **no-signup demo workspace**: "Try the demo" on the home page,
    `POST /auth/demo` makes a short-lived demo account with the showcase tables and views
    (migration `1796100000000-DemoAccount.ts`; `NoDemoGuard` keeps demo accounts off API keys,
    MCP, webhooks, URL import, export, 2FA, billing and account deletion; expired demos are
    swept). It conflicted with #368 (its showcase had a form); `resolve.yml` merged `main` in
    and took the form out of the seed, then the owner OK'd the merge.
  - **#368** (#358): **shareable forms removed** everywhere (routes, `/f/:id`, plan caps, help,
    smoke tests).
  - **#369** (#359): Ask AI's intro is one short line with a help link; Clean up and Paste text
    have tooltips.
  - **#370** (#361): a grid density setting, Comfortable and Compact.
  - **#371** (#366): renaming or moving a table or folder onto a name already in its folder is
    refused.
- **Shipped 2026-11-28 (afternoon, earlier):**
  - **#365** (#356): **dates leave the backend as ISO 8601 UTC with milliseconds everywhere**
    (`/api/v1`, MCP, webhooks, Ask AI); the grid formats them for display. Owner's decision: no
    compatibility mode, there were no outside clients. (agent-evals' `parse_db_date` reads both
    the old `YYYY-MM-DD hh:mm:SS A` format and ISO; its `AGENTS.md` says so.)
  - **#367** (#357): **folders** in the tables pane (make, rename, delete with their tables,
    move tables in and out, "Move to folder…"); MCP `create_folder`, and `list_tables` shows
    each table's folder.
  - **#362** (#352): the Guide's Examples section removed, the repo's examples linked.
  - **#363**: the blank editable row when a grid filter fails or matches nothing.
  - **#354** (#353): **auto-merge retries** when `main` moved under it ("Base branch was
    modified"), and a **sweep** on every push to `main` and every CI run on `main` re-runs
    auto-merge for each open `review-ok` PR. (#347 had sat unmerged for that reason after a
    docs push to `main` landed 3 seconds before its merge.)
  - **#347** (#345), **#349** (#348), **#351** (#350): the Account page's API keys section,
    Profile fields, Profile first.
- **Shipped 2026-11-28 (morning):**
  - **#341** (#332): the public "How it's built" page with the agent pipeline.
  - **#346** (#342): the Account page in sections with a left nav (`?section=profile|usage|
api-keys|security|history|data`). Each section's forms mount when it opens, so a form that
    copies a prop into its fields needs an `immediate` watcher (#348).
  - **#344** (#343): `ElInputNumber` and `ElCheckbox` registered in `main.js` (a key's own rate
    limit and Clean up's tick boxes rendered as nothing). An unregistered `<el-*>` renders
    silently as nothing; check `main.js` when using a new one.
- **The owner's later board items:** #340 (React support-desk example at
  `examples.invokedb.com/react-demo`: static build + a small Node server holding the key,
  receiving signed webhooks, streaming them by SSE; its PR must carry `hold`, owner steps listed
  in the issue), #328 (MCP OAuth, `you`: decisions, best in a local session), #334 (demo video,
  `you`, best after #328).
- **agent-evals keys:** the owner doesn't mind them being seen in chat (a portfolio piece);
  don't suggest rotating them. agent-evals is cloned on the Mac mini too (2026-11-28), with its
  `.env.local`.

- **Shipped 2026-11-27** (agent PRs from issues the owner filed in a local session):
  - **#319** (#318): the admin accounts table's number headers line up with their cells.
  - **#323** (#320): the link picker names the linked table, opens with a single click, keeps
    Save visible.
  - **#325** (#321): "Fill links by matching" in a link column's settings (preview the counts,
    then **Link rows**; **Save** only saves the settings, which confused the owner).
  - **#326** (#322): Ask AI reads the account's other tables (`run_query` takes a `table`;
    `propose_rows` can carry explicit rows); it still writes only to the open table.
  - **#327** (#324): Table from a Description reads the account's tables and builds rows from
    their real values.
  - Also merged: **#312**/**#316** (the queue and `implement.yml` take repair-opened `agent`
    issues), **#313** (CodeQL #19), **#314** (#279, an account's data deleted with it), **#317**
    (#268).
- **The board's auto-add missed issues (#321, #322, #324, #340, #342, #345)** because its
  filter was GitHub's default `is:issue,pr is:open label:bug` (only bugs). Fixed 2026-11-28: the
  filter is now `is:issue is:open`. Still check a new issue landed (see the queue section below).

- **Shipped 2026-11-26 (owner session):**
  - **Light and dark theme** (#290, reached `main` inside **#301**; #290 closed by hand). In light mode the app header
    and the tables pane's icon rail stay a slate (`$light-rail` in `theme-tokens.scss`).
  - **#301, theme polish** found testing it: column defs carry the backend's fields in
    `colDef.context` (`h-data-grid/col-def.js`, #295/#296; ag-grid 36 flags unknown colDef
    properties, so strip strays like `row_num` in `to_grid`); the grid's top-bar buttons fold
    into the More (…) menu when the bar is narrow (#297/#298); "Loading..." only after 400 ms;
    Help moved into the account menu; a redesigned **pricing page** (plan cards, Starter
    featured, yearly prices); dark form pages and the home hero use a soft indigo glow
    (`form-page-bg` token); `batch_create` with an empty batch is a no-op; table rows in
    `thead`/`tbody` (#299).
  - **#303**: the UI test's theme step checks the page background (the header stays slate).
  - **#306, the rebrand** (#304): home page, title and meta tags, help, guide and README now say
    "The database for you and your AI agents" with the label "Agentic web database". The GitHub
    repo's description and topics (`ai-agents`, `agentic-ai`, `mcp-server`) were updated to match.
- **#307, the MCP server (#305): merged and live** (`https://api.invokedb.com/mcp` answers 401
  without a key). `POST /mcp` with an API
  key; tools `list_tables`, `describe_table`, `query_rows`, `count_rows`, and for read-write keys
  `create_rows`, `update_rows`, `delete_rows`. **No MCP SDK** (chosen in the session and explained
  in the PR: the SDK pulls in Hono, Express, jose and more); `src/core/mcp/mcp.ts` is a small, pure, stateless
  JSON-RPC implementation, checked with the official SDK client 1.32.2. The Account page's API
  Keys panel has a "Use with AI agents" box; help topic `agents`; AGENTS.md has the conventions.

- **Shipped 2026-11-25/26** (agent + owner sessions): scoped API keys (#179); **AI** (Haiku 5.5,
  capped per `docs/PRICING.md` 3.5): one **Ask AI** button on the grid that answers questions
  (read-only queries), proposes rows (#235), edits rows with a preview and undo (#243), cleans
  up data (#278), turns pasted text into rows (#284), plus AI columns (#292) and Table from a
  Description; **per-plan limits and a usage display** (#276, the tiers of `PRICING.md` 3.2);
  two-factor sign-in (#247), data export (#254), per-key rate limits and request logs (#255),
  audit log (#256), API quota emails at 80/100% (#291); schema diagram, calendar and map views,
  help pages and a live changelog (#260, #267), the Python client (#258), the **admin area**
  (#283, #289), self-hosted **error tracking and `/status`** (#293); Stripe-era leftovers
  removed (#294); an account menu at the top right (#271, #273).
- **Removed:** dashboards (#209 → removed in #265; data dropped in production).
- **#184 shipped** (#280: read-only over-cap accounts, deleting idle free accounts).
- **Billing shipped, off in production** (#129, **#310** merged 2026-11-26; replaced #153,
  closed): see "Stripe and going live" below.
- **Board after the 2026-11-27 cleanup:** #150 (workspaces) and #213 (staging) closed as not
  planned. New, in order: #328 MCP OAuth sign-in for claude.ai/ChatGPT connectors (`you`:
  decisions in the issue), #329 MCP table/column tools, #330 MCP view tools, #331 `/agents`
  quickstart page (all three shipped by 2026-11-28), #332 "How it's built" page (shipped), #333
  no-signup demo workspace, #334 demo video. The current order is in "Where things stand".
- **Incident (2026-11-25), fixed:** a stale local `prod.env` was pushed to Dropbox and the
  server, which turned off Google/GitHub sign-in for a few minutes. Always `npm run
secrets:pull` (and check `secrets:status`) before editing or deploying `prod.env`.
- **Production secrets now set** (`prod.env`): `ANTHROPIC_API_KEY`,
  `HORIZON_AI_MONTHLY_BUDGET_USD=20`, `HORIZON_AI_MODEL=claude-haiku-5-5`, `HORIZON_TOTP_KEY`
  (never change it: 2FA users would be locked out), `HORIZON_ADMIN_EMAILS` (the owner).
- **Production:** one DigitalOcean droplet running `docker compose` (Caddy, API, CSV processor,
  Postgres 17, Mongo 8). Nightly encrypted off-site backups, UptimeRobot, Healthchecks, Mailgun
  email, Cloudflare DNS and Email Routing, Google and GitHub sign-in (checked by hand).
- **Delivery:** every change goes through a PR: CI, a Claude review, auto-merge for safe PRs,
  deploy on merge, then E2E. Claude workflows also repair failed CI/CD/E2E, revise after review,
  resolve conflicts, work `agent`-labelled issues in board order, fix or dismiss CodeQL alerts
  every 3 hours and update npm packages monthly. Merged branches are deleted automatically.
- **Tests:** backend unit tests (Jest, ~1,000), the API smoke test and the Python client's tests
  on every PR; the UI test
  (`scripts/ui-smoke.mjs`) runs **against production** only (`e2e.yml`: nightly 06:00 UTC and
  after each deploy, as `e2e@invokedb.com`; a failure sends Telegram, keeps a masked screenshot
  and starts repair). The frontend has no tests of its own.

## Stripe and going live (2026-11-26)

- **The code is done** (#310): Starter and Pro, monthly or yearly, through Stripe Checkout; the
  Customer Portal to change plan, cancel or update the card; a signed webhook
  (`POST /billing/webhook`) that re-reads the customer's subscriptions from Stripe and sets the
  plan; the 14-day grace period on a failed payment; the subscription cancelled when grace ends
  or the account is deleted. How it works: AGENTS.md ("Billing") and `docs/OPERATIONS.md`
  ("Stripe"), which also has the dashboard setup steps.
- **Production:** merged and deployed with **billing off**: `prod.env` has no Stripe keys yet,
  so the upgrade buttons are hidden and `/billing/*` answers 503. Nothing else is needed until
  the business can take money.
- **Stripe sandbox:** a separate Stripe account named **InvokeDB** (not the owner's older
  otam.vercel.app account; don't use that one's keys). In its sandbox: products InvokeDB
  Starter and InvokeDB Pro with the four prices and their lookup keys
  (`invokedb_starter_month`/`_year`, `invokedb_pro_month`/`_year`), the Customer Portal
  (switching between the four prices; downgrades and cancels at the period end) and the
  default retries (8 within 2 weeks, then cancel). Tax setup was skipped (decide before live).
- **Testing locally:** the owner's `.env` has the sandbox `STRIPE_SECRET_KEY` and the
  `STRIPE_WEBHOOK_SECRET` of the Stripe CLI (installed with Homebrew). Run `npm run dev`, then
  forward webhooks without `stripe login`:
  `stripe listen --api-key "$STRIPE_SECRET_KEY" --events checkout.session.completed,customer.subscription.created,customer.subscription.updated,customer.subscription.deleted,customer.subscription.paused,customer.subscription.resumed,invoice.paid,invoice.payment_failed --forward-to 127.0.0.1:8001/billing/webhook`
  (this CLI version requires `--events`). Sign up a new account (the demo accounts are internal
  and can't buy), Account → Get Starter, card `4242 4242 4242 4242`. Checked end to end
  2026-11-26: the plan, caps and renewal date update within seconds, even with the events
  arriving out of order.
- **What blocks real money: the business.** The original InvokeDB, LLC (Ohio) was **dissolved
  in 2021** and its bank account closed. The owner doesn't want to sell as a sole proprietor
  (liability), so a **new LLC** comes first, then an EIN, an operating agreement and a business
  bank account, then Stripe's live-mode verification and the live setup, then the site's
  legal pages; the trademark renewal last. The checklist, in order: **`docs/GO_LIVE.md`**. The
  owner files the LLC themselves (step 2), **but only once someone asks to pay** (decided
  2026-11-27, "The plan" above).
- **For the session that picks this up:** ask where the owner is in `docs/GO_LIVE.md` and give
  only the next step. Claude can't file, sign, pay, enter ID/bank details or pass Stripe's
  identity checks; it can walk through each screen, then do the live Stripe setup (products,
  portal, webhook endpoint) once the account is verified, and prepare the Terms/Privacy update.

## The cloud agent's queue (fixed 2026-11-25)

- It reads the **board order** with a direct GraphQL query (#155); `gh project ... --owner`
  fails with "unknown owner type" for this user project, so never use it in workflows (#154,
  #193). `PROJECTS_TOKEN` is a **classic** token with the `project` scope (read the order, add
  issues to the board).
- A stuck agent PR (failed CI, idle, out of review rounds) gets `agent-stuck` and the queue
  **moves on** (#157), but it **holds once two agent PRs are stuck** (#159). To unblock: park
  them with `hold` (and remove `agent-stuck`), merge, or close.
- Agent-found **bugs** (not `security`) get `agent` from the workflow and are queued by
  themselves (#197); other agent-found issues wait for the owner's `agent` label.
- One issue at a time, ~10 minutes for an easy one. It can't edit `.github/workflows/` and can't
  ask questions: put decisions in the issue body before labelling.
- Watch it: `gh run list -w agent-queue.yml` (log line "Board order: …" then "Started
  implement.yml on #N"), `gh pr list --label agent-pr`.
- **The queue's 30-minute schedule is unreliable** (GitHub ran it twice in a day): the queue
  really moves on events (a PR merged, closed or labelled, an issue labelled). If a run sees an
  agent PR a moment before it's parked, it waits and nothing else wakes it; it once sat idle for
  six hours. If nothing has started for a while, `gh workflow run agent-queue.yml`.
- An `agent` issue opened by the Claude app (e.g. by `repair.yml`) is picked up without
  `agent-found` since #312/#316; the owner must still have added `agent`.
- **Removing `agent-stuck` doesn't wake the queue** (that run is skipped): run
  `gh workflow run agent-queue.yml` after it.
- **An issue that isn't on the board is never picked up** (#277 was missed by the board's
  auto-add, whose filter only matched bugs until 2026-11-28). Check with the GraphQL items query
  (the board has over 100 items: `items(first:100)` misses the newest, so use `items(last:20)` or
  page), and add it with `addProjectV2ItemById` and
  `updateProjectV2ItemPosition` (top) and set Status to Todo.
- **To hold an agent PR for the owner**, say so in the issue ("open the PR with the `hold`
  label"); the agent usually does, but check, and add `hold` if it didn't before CI and the
  review finish (auto-merge acts then). Closing an agent PR marks its issue `agent-stuck`, and a
  second queue run can re-add the label after you remove it: check again a minute later.
- A run that ends "failed" after Claude finished (e.g. "exceeding the configured maximum of 200
  turns") may still have opened its PR; look before retrying.
- **repair.yml on agent PRs** (#267, #287): it pushes the fix straight onto the agent PR's
  branch (at most 2 pushes per PR, none once `agent-stuck`), which starts CI and the review;
  elsewhere it opens a `claude/fix-*` PR. It only works on agent PRs since `allowed_bots`
  includes `claude` (#287).

## Decisions to respect

- **Pricing direction** (2026-11-24): a **very limited free tier** so people can try it out,
  then paid tiers through **Stripe** (#129, shipped in #310, off until the business is set
  up: `docs/GO_LIVE.md`). Caps and prices come from the pricing review (#137). This replaced
  "a trial instead of a free tier".
- **No selling as a sole proprietor** (2026-11-26): real payments wait for a new InvokeDB, LLC
  (the old one was dissolved in 2021); the owner files it, **when someone asks to pay**
  (2026-11-27). Trademark renewal is done last.
- **Direction** (2026-11-27): the SaaS, finished end to end, as a portfolio piece; see "The
  plan" at the top.

- **Pricing decided** (2026-11-25, `docs/PRICING.md`): Free / Starter $9 / Pro $29 with the
  caps of 3.2 (incl. audit log 7/30/90 days, per-key limits on paid tiers only), no trial,
  the behaviour of 3.4 (read-only over the caps after a downgrade, idle free accounts deleted
  after 6 months with warnings). Enforced by #276 (and #184 when it merges).
- **AI costs are capped in the pricing** (2026-11-25, `docs/PRICING.md` 3.5): Haiku 5.5 for
  every tier, monthly allowances (Free: 10 questions, 50 generated rows; every AI-column cell
  counts as a row), a dollar budget per account and server-wide. **No Sonnet add-on** (#224
  closed 2026-11-27, not needed). AI features go through `AiSpend` and `AiClient`.
- **One AI button** (2026-11-25): everything AI on a table lives in **Ask AI**; the AI never
  saves by itself (proposed rows and edits are reviewed, then saved by the user).
- **Dashboards removed** (2026-11-26): the owner didn't want them (#264).
- **No map work** (2026-11-26): the basic map view (#211) stays; no base map or geocoding (#245
  closed).
- **Admins** (2026-11-26): `HORIZON_ADMIN_EMAILS` + a verified email + a second factor: our
  two-factor sign-in for a password account; a Google/GitHub-only account (no password) passes,
  trusting the provider (#288).
- **Error tracking is self-hosted** (2026-11-26, #212/#293): no outside service.
- **Positioning** (2026-11-26, #304): "The database for you and your AI agents", labelled an
  "agentic web database". Claims on the site must be features that ship; agents connect through
  the API and the MCP server (#305).
- **Look** (2026-11-26): in light mode the app header and icon rail stay slate; the pricing page
  features **Starter** as "Most popular" (`FEATURED_PLAN` and the taglines in `pricing.js`); dark
  form pages and the home hero use the indigo glow.

- **No UI test on PRs for now** (2026-11-24): it would add ~1 minute before a PR can merge;
  the owner prefers faster merges. Revisit if UI breakage keeps reaching production (as
  ag-grid 36 did, #127).
- **CodeQL false positives are dismissed by `security-fix.yml` itself** (#124), not the owner.
- **Production API keys from the old `Math.random()` generator aren't rotated** (not now).
- **The agent may merge its own PR for fixes to the automation** once CI passes, including
  `.github/` changes; say what was merged.
- **Local permission carve-outs** (2026-11-25, `.claude/settings.local.json`, gitignored): the
  agent may run `gh pr merge`, `gh pr edit`, `gh issue edit` and `gh run cancel` without a
  prompt. Merge only what the owner asked for or automation fixes, and say what was merged.
- **Docs stay in the repo** (2026-11-25): agents and workflows read them; the wiki only has an
  overview page with the diagrams. `OPERATIONS.md` stays in the repo too.
- Dev-only Dependabot alerts that can't reach production may be dismissed as tolerable risk
  (alert #2, `minimatch` via jest/nodemon).

## Working rules (beyond AGENTS.md)

- **Production is real.** Run `deploy/deploy.sh` server commands (`up`, `migrate`, `init-db`,
  `compose`, `bootstrap`) only when the user asks. `up` ships the committed `HEAD` of the
  checked-out branch, so deploy from `main`, and **run `npm run secrets:pull` first**: `up`
  copies the local `deploy/prod.env` over the server's (a stale copy once nearly turned off the
  backups and Telegram).
- **Don't run the smoke tests locally** unless asked; CI runs `api-smoke.mjs`, and `e2e.yml`
  runs the UI test. To try a `ui-smoke.mjs` change against production before merging, run
  `gh workflow run e2e.yml --ref <branch>`.
- Check backend changes with build + `npm test` (`verify-backend`), frontend changes with build,
  lint and `typecheck`.
- **After pulling `main`, run `npm run db:setup`** before `npm run dev`: a new migration otherwise
  shows up as errors like `column Account.plan_state does not exist` (sign-in fails). It only
  runs pending migrations.
- **Edit files with the Edit/Write tools**, not inline `python3`/heredoc scripts: auto mode
  can't read those, stops for approval and then times out.
- The owner reads GitHub notifications in the GitHub mobile app (email is off), so `needs-owner`
  and `agent-stuck` reach them as @mentions there.

## Things to know

- **The owner's GitHub account is `stevehetzl`** (renamed from `stevehetz` on 2026-11-28).
  GitHub redirects the old repo URLs until someone takes the old name; #381 moved the code
  over, and the docs say `stevehetzl`. Workflows use `github.repository_owner`. Older issues,
  PR bodies and the agent-evals `runs` rows still hold old URLs (they redirect). `gh auth
status` may still label the login `stevehetz`; it's only the saved name.

- **The repo is public.** History was scrubbed of secrets on 2026-11-14 and force-pushed; any
  older clone must be re-cloned. `~/dev/invokedb-pre-scrub-2026-11-14.bundle` holds secrets:
  never push it. Artifacts are public too, so never upload a Playwright trace from CI.
- **Secrets:** `.env` and `deploy/prod.env` (gitignored) and the SSH key `~/.ssh/invokedb` sync
  to Dropbox with `npm run secrets:push`/`pull`; `secrets:status` should show `same`. GitHub
  secrets: repo (`CLAUDE_CODE_OAUTH_TOKEN`, `PROJECTS_TOKEN`, `E2E_*`, `TELEGRAM_*`) and the
  `production` environment (deploy).
- **SSH to production only from the user's home IP** (Cloud Firewall `invokedb-prod`). If SSH
  times out, the home IP changed: update the rule, or use the droplet's Web Console.
- **`HORIZON_WS_SERVER_TOKEN`**: the shared secret backend processes register with the
  websocket broker. Optional locally, required elsewhere; the same value in every process.
- **`GET /health`** answers 200 once the process's websocket clients are registered (503
  before); `api-smoke.mjs` and `e2e.yml` wait on it. UptimeRobot watches `/auth/authorize`,
  which doesn't touch the DBs.
- **Logins:** locally `demo@invokedb.com` … `demo7@`, password `password`. In production those
  accounts have random passwords and API keys; get in with a password reset (mail to
  `@invokedb.com` reaches the support Gmail).
- **GitHub Actions gotchas** (learned building the automation):
  - Anything done with the workflow token starts no other workflows, and `workflow_run` doesn't
    fire for its runs; only `workflow_dispatch` is exempt. So automerge starts CI, CI starts CD,
    CD starts E2E, and the agent workflows poke the queue directly.
  - Inside `claude-code-action`, `gh` uses the Claude app's token (which does start workflows);
    `git push` only does with checkout's `persist-credentials: false` (#46).
  - A dispatched CI run doesn't count toward a PR's required checks (#40).
  - `claude-code-action` only runs a workflow file identical to `main`'s, so a PR changing
    `review.yml` gets "no verdict line" and `review-changes`; expected (#31, #34).
  - It refuses bot-started runs unless the bot is in `allowed_bots` (#35).
  - A PR merged with the workflow token doesn't close its `Closes #N` issues (#67).
  - `gh --jq` has no `--arg`; use `env.NAME` in the filter.
  - A fix PR merged into a PR branch with the workflow token starts no CI there; repair now
    pushes onto agent PR branches instead (#135, #267). For anything else, close and reopen the
    PR to start its CI.
  - GitHub's scheduled (`cron`) runs are best-effort: they can be hours late or skipped.
- **Open loose ends are issues** (see the board). `/api/v1/get` leaving out empty cells looks
  intended.
- **Background:** Mailgun sends from `mail.invokedb.com` because the old account still holds
  `mg.`; Hetzner was dropped (US prices tripled, June 2026); a bigger droplet is a resize (raise
  `MONGO_CACHE_GB` and `PRC_CPUS`). An SSO login never links to an account that has a password
  (`password_account`), since password signup doesn't verify the email.
- **MCP servers:** `playwright` (real Chrome; never to check changes unless asked) and
  `mongodb` (read-only, `connectionId: "preconfigured"`); see AGENTS.md.

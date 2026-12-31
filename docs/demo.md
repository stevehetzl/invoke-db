# No-signup demo

Covers the throwaway account behind "Try the demo" (#333): `core/demo/`, `application/demo/`,
`web/http/_auth/demo.guard.ts` in `packages/horizon-be/src`; `core/demo.js` and
`components/demo-off` in the frontend.

- `POST /auth/demo` makes an account with `demo_expires_at` (24 hours on), no password and a
  `demo-<hex>@demo.invalid` email. There is no mailbox: `EmailManager` drops anything sent there.
- **`NoDemoGuard` refuses a demo's writes** (403 `demo_account`) to API keys, MCP, connected apps,
  webhooks, URL imports, export, two-factor, billing and account deletion. **A new feature that
  reaches outside the account, or outlives it, needs the guard too.** Put it after the bearer guard.
- The bearer strategy also refuses keys and connected apps of a demo account, whatever the route.
- Caps are `DEMO_PLAN` in `plans.ts`: no API calls, URL sources or webhooks, and a taste of AI.
- Limits: 3 per IP a day (in memory; only accounts made count) and `HORIZON_DEMO_MAX_LIVE` (50)
  live. Refusals are 429 `demo_limit` and 503 `demo_busy`.
- `demo-seed.service.ts` fills it with the showcase (`showcase.ts`) through the usual services. The
  AI column's cells get their hashes, so filling it spends no AI.
- Sessions end at expiry. `DemoService.sweep` (processor, hourly) deletes the accounts through
  `AccountDeletionService`.
- The admin area counts demo accounts apart, and they send no signup alert.
- `scripts/screenshots.mjs` makes one demo per run, so it counts toward the 3 a day.

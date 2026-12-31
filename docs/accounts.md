# Accounts, sign-in and the admin area

Covers sessions, email verification, two-factor, onboarding, data export, account deletion and the
admin area: `core/` and `application/` `account*`, `email-verification`, `two-factor`, `onboarding`,
`audit`, `admin` in `packages/horizon-be/src`. Google/GitHub sign-in: `docs/OPERATIONS.md`.

## Who is calling

- `req.user` is a `Session` for a login token and an `Account` for an API key or a connected app's
  token. Use the helpers in `web/http/_auth/request-account.ts`: `session_account_id` (the app's own
  routes), `api_key_account` (`/api/v1`), `mcp_account` (`/mcp`). They refuse the other kinds.
- The frontend still sends `account_id` to some routes. It is accepted and ignored.
- `HttpStrategy` refuses sessions of deleted accounts and expired demos, and keys of unverified and
  demo accounts.

## Email verification (#132)

- `create-account` **answers the same for an email that is taken** (that address gets a "someone
  tried to sign up" email), so sign-up can't be used to find out who has an account.
- An unverified account can sign in and make folders, but not tables (403 in
  `FileDirectoryService.create`). Its API keys are rejected and it gets no AI.
- Links are rows of `email_verification`: 24 hours, one per account. Google and GitHub accounts are
  created verified.

## Two-factor (#214)

- Optional, for password accounts only: Google/GitHub sign-in never asks.
- The TOTP secret is AES-256-GCM encrypted under `HORIZON_TOTP_KEY` and bound to the account id.
  Without the key (outside local mode) nobody can turn it on. **Changing the key breaks every
  authenticator already set up.** Recovery codes are kept as SHA-256.
- Each code works once: a TOTP step must be later than `last_used_step`, and a recovery code is
  removed, both in one conditional `UPDATE`. Keep that atomic. 10 attempts per account per hour.
- With it on, `POST /auth/login` answers a challenge (in memory, 5 minutes, 5 tries), not a session.

## Onboarding (#143, #169)

- One `tracking:onboarding:acct_<id>` document holds the checklist and the funnel's times. Recording
  must never fail the request. `OnboardingInterceptor` ticks "call the API" on `/api/v1` and `/mcp`.
- `npm run onboarding:funnel` prints the funnel (`docs/OPERATIONS.md`).

## Data export (#215)

- `POST /account-export` queues an `ACCOUNT_EXPORT` job (a `job` row with no `file_id`). The
  processor streams the zip into `$HORIZON_FILE_SHARE/exports/` and removes it after 24 hours.
- The download needs the owner's session. **Webhook secrets are left out of the export.**
- `zip-writer.ts` uses `zlib` only and has no ZIP64.
- A few exports a day are allowed, so many `api-smoke.mjs` runs on the same databases hit the 429.

## Deleting an account (#279)

- `AccountService.delete_account` marks it deleted, ends its sessions, then deletes everything
  through `AccountDeletionService`. `DeletedAccountService` finishes failed ones hourly, so every
  step must be safe to run again.
- **It first cancels the Stripe subscription**, and refuses the deletion if that fails
  (`set_before_delete`, set by `BillingService`). `AccountDeletionService` alone cancels nothing:
  never call it directly for an account that may pay.
- **A new store of account data goes in its lists:** `ACCOUNT_TABLES` (Postgres) or
  `SHARED_TRACKING_COLLECTIONS` (Mongo), and `SHARED_TRACKING` in `scripts/api-smoke.mjs`.
  Collections named `...:acct_<id>` are found by name. Files need their own step (see exports).

## Audit log (#217)

- `AuditService` records row, column, table and API key changes, with the actor (a person, a key, a
  connected app or an admin). Recording never fails the request.
- Not recorded: reads, CSV uploads, URL syncs, column widths and order.
- Entries are kept for the plan's `audit_keep_days`; the processor prunes them hourly.
- Old entries may name a form (removed in #358) and must still show.

## Admin area (#277)

- An admin is on `HORIZON_ADMIN_EMAILS`, not deleted, with a verified email and a second factor. An
  account with no password passes on Google's or GitHub's (#288, the owner's decision).
- `AdminGuard` runs on **every** `/admin` route: session only, 404 for anyone else, rate-limited.
- **Never rows, never impersonation.** It shows counts, names, sizes and key prefixes.
- Actions refuse the admin's own account, go into that account's audit log with an `admin` actor,
  and drop the 3-minute snapshot the numbers come from. Deleting needs the email typed again.
- Demo accounts are left out of every figure and list, and counted apart.

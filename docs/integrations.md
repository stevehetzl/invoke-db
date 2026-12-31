# URL imports and webhooks

Covers the features that connect to addresses users give us: `core/url-import/`, `core/webhook/`,
`application/url-import/`, `application/webhook/` in `packages/horizon-be/src`.

## Calling an address a user gave

- **Private and internal addresses are refused on the address actually connected to**, not only on a
  lookup before it, so a DNS answer can't change in between. Any new outbound call to a user's URL
  needs the same: `is_private_address` in `url-import.ts`, used in `url-fetch.ts` and
  `webhook-send.ts`.
- Imports follow a few redirects and check each again; 10 MB, 30 s, standard ports only. Webhooks
  follow **no** redirects; 10 s.
- `HORIZON_WEBHOOK_TEST_HOSTS` lets the smoke test's receiver on `127.0.0.1:8199` through. Only
  `smoke-env.sh` sets it. **Never set it in production.**
- `tracking:url_source`, `tracking:webhook` and `tracking:webhook_delivery` are shared by all
  accounts: always filter on `account_id`.

## Import from a URL (#144)

- Routes are session only. The fetch runs in the processor (`URL_IMPORT` and `URL_SYNC` jobs).
- A re-sync replaces the rows or upserts on a key column (`url-sync-processor.ts`). **Everything is
  checked before anything is written.**
- The smoke tests import this repo's files from raw.githubusercontent.com, so they need internet.

## Webhooks (#140)

- Signature: `InvokeDB-Signature: t=<unix>,v1=<hex HMAC of "<t>.<body>">`. Receivers depend on it.
- Row creates, updates and deletes from the app and `/api/v1` are sent. CSV uploads and URL syncs
  are not. `WebFileService` queues, `WebhookPrcService` sends in the processor.
- Through `/api/v1` (#494) a read-write key manages only the webhooks of a table it reaches: never
  the account's "every table" ones, and not with an app key. **The secret is answered once, on
  create, and never listed** (`key_view`).

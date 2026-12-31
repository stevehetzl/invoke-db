# Plans, limits and billing

Covers plan caps, the read-only state, idle accounts and Stripe: `core/plan/`, `core/billing/`,
`core/tracking/`, `application/plan/`, `application/billing/` in `packages/horizon-be/src`.
The caps and why: `docs/PRICING.md` 3. Stripe's setup: `docs/OPERATIONS.md` "Stripe".

## Caps (#183)

- `core/plan/plans.ts` holds every cap of every plan. **Nothing else hard-codes a plan limit.** The
  pricing page is built from it (`GET /plans`, public), and so are the usage meters (`GET /usage`).
- Subscription ids map FREE → Free, BASIC → Starter, PLUS and PREMIUM → Pro.
- `INTERNAL_EMAILS` (only with a verified email) and `account.internal` (set by an admin, #277) have
  no counted caps.
- `TrackingManager.plan()` gives an account's caps and enforces them, with reservations against
  races. `assert_room` covers webhooks, views and URL sources.
- Rows are summed from each table's metadata. Storage is `dbStats` `dataSize`, cached 30 s. The
  monthly API quota is an atomic `$inc` per UTC month; the rate limit is an in-memory token bucket.
- The 80% and 100% quota emails (#274) are claimed once a month on the `tracking:api_month` document
  and sent off the call's path.
- A refusal is 403 (413 for an upload, 429 for quota or rate) with `code: 'plan_limit'`, `limit`,
  `cap` and `upgrade_url`. `AllExceptionFilter` passes these on; the frontend's `request.js` emits
  `plan_limit` on the bus and `plan-limit-notice` shows it.
- Deleting rows or tables never locks anything.

## Read-only accounts (#184)

- `account.plan_state` is `active`, `grace` (failed payment: full access for 14 days, then Free) or
  `read_only` (over the plan's caps). It is apart from `locked`: neither touches the other.
- **Every path that adds or changes data must call `TrackingManager.check_not_read_only`** (403
  `plan_read_only`, with `over`): rows, columns, tables, uploads, new views, webhooks and URL
  imports, AI fills. Reads, exports and deletes don't: deleting is how an account gets back under
  its caps. The AI column processor waits while an account is read-only.
- `check_account_lock` is the check for `locked`. A new write must call it too, **deletes included**
  (#172, #560). The one exception: an account locked for holding more tables than its plan allows
  (`TABLE_LOCK_REASON`) may still delete tables, which is how that lock lifts.
- The state is worked out again on each refused write and after deletes, so it lifts at once.
  `PlanStateService` also sweeps every account daily in the processor.

## Idle free accounts

- Warned at 5 months and a week before 6, then deleted through `AccountDeletionService`
  (`core/plan/idle.ts`, `idle-account.service.ts`). Every warning gives at least a week's notice.
- Never touches paid, internal or deleted accounts. Without Mailgun (outside local mode) nobody is
  warned, **so nobody is deleted**.
- The clock is the last sign-in (`SessionManager.create_session`) or the last API call
  (`TrackingManager.update_req_count`). A new way to use an account should count too.

## Stripe (#129)

- `billing.service.ts` is the only place that calls Stripe (its client is made in
  `stripe-client.ts`). `core/billing/billing.ts` has the pure rules; prices are found by lookup key.
- `POST /billing/webhook` checks the signature over the raw body (`rawBody: true` in `main.ts`),
  skips event ids already in `stripe_event`, then **re-reads the customer's subscriptions from
  Stripe** and sets the plan from them, **never from the event or the browser**. So late, repeated
  or simultaneous events can't leave the wrong plan. Then it calls `PlanStateService.refresh`.
- A failing payment starts grace; a paid one clears it. With no paying subscription the account goes
  to Free, but only if its plan came from Stripe (`stripe_subscription_id`): **a plan an admin set
  is left alone**.
- The end of grace and account deletion cancel the subscription, through listeners on
  `PlanStateService` and `AccountService`.
- Checkout and portal routes are session only.

## Test-only settings

- `HORIZON_TEST_PLANS` gives demo5, demo6 and demo7 tiny caps, and `PUT`/`DELETE /test-plan` (404
  without it) moves them between plans. The daily sweep skips them.
- `STRIPE_API_BASE` points at a stub on `127.0.0.1:8196`; the smoke test signs its own events.
- Only `scripts/smoke-env.sh` sets these. **Never set them in production.**

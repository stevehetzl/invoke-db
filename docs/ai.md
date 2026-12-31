# AI features

Covers Ask AI, generated rows and tables, AI edits, cleanup, pasted text and AI columns: `core/ai/`,
`core/ai-column/`, `application/ai/`, `application/ai-column/` in `packages/horizon-be/src`, and the
grid's `ask-dialog`, `cleanup-panel` and `ai-column-dialog`. Costs and allowances: `docs/PRICING.md`
3.5. Setup: `docs/OPERATIONS.md` "Anthropic API".

## Rules for every AI feature

- `ai-client.ts` is the only place the Anthropic SDK is used. AI is off without `ANTHROPIC_API_KEY`
  and `HORIZON_AI_MONTHLY_BUDGET_USD`.
- **Every call goes through `AiSpend`** (`ai-spend.ts`): it checks the server's budget and charges
  the account and the server. Allowances are in `plans.ts`. Unverified accounts get none.
- **`AiSpend` doesn't enforce the account's allowance:** reserve its questions or rows before calling
  the model (`AiUsageManager`, through `AskService.reserve_question` or `AiService`), and hand back
  what isn't used.
- **Never trust the model's output.** Its input to a tool is checked down to read-only query keys and
  then by the same parser as `/api/v1` (`parse_row_query`, `row-aggregate.ts`). Rows go through
  `check_rows`. An edit is a spec from a fixed list of changes, never code.
- **The model never writes.** It proposes; the user reviews and saves. AI columns fill only after the
  owner confirms.
- It reads only the caller's tables, found through `get_by_account_id`.
- Current models refuse a forced `tool_choice`, so the first turn is `auto` and the prompt asks for
  the query.
- **Tests never call the model.** `smoke-env.sh` points `ANTHROPIC_BASE_URL` at a stub on
  `127.0.0.1:8197`. It recognises requests by their shape (`<pasted_text>` in the prompt, a schema
  with `values`, `propose_table` on offer), so a changed prompt or schema may need the stub in
  `api-smoke.mjs` and `ui-smoke.mjs` changed too.

## Ask AI (#149, #234)

- There is one AI button on the grid. The model reads with `run_query` and `aggregate_rows` (other
  tables by name, #322), but **rows and edits are only ever for the dialog's table**.
- `propose_rows` counts as AI rows. The dialog's "Add to table" hands them to the grid for review.
- Rows count when asked of the model, used or not; rows never asked for are handed back.
- The `generate-rows` route has no button any more and is kept on purpose.

## Edits (#204)

- `EditService.preview` works out before and after for at most 500 rows and writes nothing.
- `apply-edit` writes through `batch_update_internal`, **only to rows that still hold `before`**, and
  calls no model. Undo is the same route with before and after swapped.

## Cleanup (#206)

- The checks run in code on the first 500 rows, in order on a working copy, so each fix builds on the
  earlier ones while `before` stays the stored cell. The model judges only spellings and
  near-duplicates, and its answer is kept only where it names what it was sent.
- `delete-rows` deletes only rows that still hold `before`. **Rows that a link column points at are
  never offered or deleted** (`rows_linked_to`), since deleting clears those links.
- A table with columns the scan can't see (links, two columns of one name; `sees_whole_rows`) gets
  no duplicate checks, and `delete-rows` refuses it.
- Undo re-creates rows with new ids. `before` has dates as ISO strings, compared as dates and
  written back as `Date`s.

## Pasted text (#207)

- A text value whose words aren't in the pasted text is made null, so nothing is made up.
- It reserves the AI rows left (at most 200) first and hands back the ones not made.

## Tables from a description (#148, #324)

- With tables in the account, the design is a tool loop of at most 4 turns that may read them.
  `account-tables.ts` is the table reading it shares with Ask AI.

## AI columns (#205)

- Each row keeps its cells' state under `_ai.<field>`: `h`, the hash of the settings and inputs, and
  `s`, why it wasn't filled. `WebFileManager` drops `_ai` from row writes, and **the API never shows
  it**.
- Changed settings or a column type change need a new confirmed fill. After a fill, row writes and
  URL syncs mark rows dirty, and `AiColumnService.tick` (processor, every 5 s, its own loop, not the
  job table) fills them, one AI row each.
- `tracking:ai_column` is shared: filter on `account_id`, except in the processor's `claim`.

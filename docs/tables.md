# Tables, rows, queries and views

Covers grid data, columns, queries, links, views, templates and live changes: `core/web-file/`,
`core/view/`, `core/live/`, `core/schema-diagram/`, `core/table-template/`, `application/web-file/`,
`application/file-directory/` in `packages/horizon-be/src`.

## Storage

- Native Mongo driver, no mongoose. One database per account, `horizon:acct_<id>`, with
  `dg:row:file_<fileId>:acct_<id>` and `dg:column:...`. Names are in `core/mongodb/collections.ts`.
- `horizon:tracking` holds counters and settings. Its collections without `acct_<id>` in the name
  (`tracking:view`, `tracking:webhook`, `tracking:audit`...) are **shared by all accounts: always
  filter on `account_id`**. The only exceptions are the processor's own prunes and claims.
- Await bulk writes, and skip empty batches: Mongo refuses them.

## One way in for writes

- Row and column writes go through `WebFileService`, and table create, rename, move and delete
  through `FileDirectoryService`. That is where caps, read-only, webhooks, the audit log, AI columns
  and live changes are handled. **A path around them must do all of that.**
- **Ownership is the caller's job:** call `WebFileService.validate` before any row or column method,
  and for tables `update_owned`, never `update`.
- Both check the account lock themselves (`FileDirectoryService` in `create`, `update_owned` and
  `batch_delete`; its `update` is internal and doesn't). The processor checks it again before it
  loads a CSV upload (#560). `batch_delete` lets the table-limit lock through (`docs/plans.md`).
- Stored rows also hold `_ai` (the state of AI columns): build an API answer from the table's
  columns, never from the raw document.
- `LiveChangeService` (#458) tells the account's open tabs. It is never awaited and never throws.
  `RequestTabInterceptor` keeps the request's `X-InvokeDB-Tab`, so a tab skips its own changes.
- CSV uploads, URL syncs and column type jobs report as `WEB_FILE_PROCESS_*` instead, and fire no
  webhooks. Uploads and syncs write no audit entries; a column type job is audited when it's queued.

## Queries (#141, #541)

- `row-query.ts` checks a `/query` or `/count` body against the table's columns and builds the find.
  The cursor is a keyset on the sort columns plus `_id`.
- `row-aggregate.ts` does the same for `/aggregate`, the MCP tool and Ask AI. It runs with a 10 s
  `maxTimeMS`. Pages and groups are capped at the plan's `query_page`.
- Never pass a caller's filter to Mongo unchecked: go through these.
- `/get` and `/search` keep their old behaviour.
- Express 5 runs with `query parser: extended`, so `sort[a]=desc` parses.

## Link columns (#147)

- A cell is an array of row ids or null. `WebFileService` checks that the linked table belongs to
  the same account; `resolve_links` refuses ids that aren't its rows, before the row count goes up.
- **Deleting rows clears them from every link to them** (the owner's decision), and so does a URL
  re-sync that replaces the table. Deleting the linked table empties the cells and turns the columns
  into string columns (#175).
- Fill by matching (#321, `link-match.ts`) fills only empty cells, and only counts without
  `apply: true`.

## Views (#146, #211)

- `core/view/view.ts` checks a view's settings against the columns. Filters are kept in the grid's
  own format. Routes are session only.
- The grid applies a grid view itself; moving a kanban card is an ordinary row update.
- Calendar days are UTC, at most 62. The map draws points on an SVG grid: **nothing is fetched from
  a map service**. Charts are SVG with no library.

## Templates and the diagram

- Table templates (#142) are JSON files in `core/table-template/templates/`, checked by
  `table-template.spec.ts`. `tsconfig.build.json` copies them into `dist/`.
- The schema diagram (#208) is laid out in the backend; the frontend draws it with the same card
  geometry, so change both together.

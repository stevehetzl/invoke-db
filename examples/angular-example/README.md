# Support desk (Angular example)

The support desk built with Angular on InvokeDB, live at
<https://examples.invokedb.com/angular-example>. It's the same app as the React version
([`../react-example`](../react-example), <https://examples.invokedb.com/react-example>), on the same
data and the same server: both show the same tickets, and a change made in one shows up in the
other's live feed.

- **Tickets** with filters (status, priority, customer) and search, through
  `POST /api/v1/query` (filters, sort, cursor paging) and `/count`.
- A **board** (kanban) of tickets by status; dragging a card is one `PUT /api/v1/update`.
- A **ticket page**: the linked customer (`expand=customer`), its comments (a filter on the
  Comments table's link column), adding a comment, changing status and priority.
- A **New ticket** form (`POST /api/v1/create`, the customer as a link cell).
- A **live activity feed**: an InvokeDB webhook on every row change, from either app, the grid
  or the API, reaches the browser within a few seconds.

Angular 22: standalone components, signals, zoneless, the router with component input binding,
no UI library. It uses the client it shares with the React version (`../shared-client`, imported
straight from its source through a tsconfig path) against the server's `/angular-example/api`, so **no API key
reaches the browser**.

## How it fits together

```
browser ──/angular-example/api/*──▶ react-example/server/ ──Bearer key──▶ InvokeDB /api/v1
browser ◀──/angular-example/events (SSE)── react-example/server/ ◀── InvokeDB webhooks
```

The server is `examples/react-example/server/` (see its README): it holds the key, passes on
only the calls the apps make, receives the webhook at `/react-example/webhook` (and the old
`/react-demo/webhook`), streams the changes to every browser of both apps and resets the data
nightly. It serves the React build at `/react-example/` and this one at `/angular-example/` (`ANGULAR_STATIC_DIR`, by default this
folder's `dist/browser`), with the same `api`, `events` and `health` under both.

- `src/app/api.ts`: every InvokeDB call the app makes (the same as the React app's `api.ts`).
- `src/app/live.ts`: the event stream, as a service with signals.
- `src/app/pages/`: tickets, board, new ticket, ticket page. `src/app/components/`: the live
  feed and the "How this works" panel.
- `src/styles.scss`: the same stylesheet as the React app.

## Run it locally

Start the server as in `../react-example/README.md` ("Run it locally"): the backend running,
the demo's tables made by `react-example/setup.mjs`, then the server on :8080 with the printed
key:

```sh
cd examples/react-example && npm install
INVOKEDB_API_KEY=... RESET_HOUR_UTC=off npm run server   # :8080
```

Then, in another terminal:

```sh
cd examples/angular-example
npm install
npm start          # ng serve: http://localhost:4200/angular-example/, proxies to :8080
```

`proxy.conf.json` sends `/angular-example/api`, `/angular-example/events` and `/react-example` to
the server. Or `npm run build` here and open <http://127.0.0.1:8080/angular-example/>: the
server serves the build itself.

Needs Node 22.22.3+ or 24.15+ (the repo's `.nvmrc` gives you a Node 22 that works).

## Checks

```sh
npm run lint    # ESLint with angular-eslint (TypeScript and templates)
npm run build   # ng build (strict templates); runs the lint first
```

CI's `examples` job runs `npm run build`, and so the lint.

## Production

The same `react-example` container as the React version (`deploy/react-example.Dockerfile` builds
both apps; `deploy/README.md`, "Example apps"); Caddy sends `/angular-example*` to it.

This folder keeps its own prettier style (`.prettierrc`) and is listed in the root
`.prettierignore`.

# Examples

- `shared-client/`: the TypeScript client for the InvokeDB API that the React and Angular
  examples share. It's private, not published to npm.
- `python-example/`: the Python client for the same API (standard library only, typed, not on
  PyPI), with `example.py` and tests (`python3 -m unittest discover -s tests`, offline; set
  `INVOKEDB_TEST_BASE` to also run them against a backend).
- `react-example/`: a support desk in React (tickets, a kanban, linked customers and comments,
  and a live activity feed driven by webhooks), with a small Node server that holds the API key.
  Deployed at <https://examples.invokedb.com/react-example> (`/react-demo` until #398, which
  redirects); its README says how to run it and how it's set up (`react-example/setup.mjs`).
- `angular-example/`: the same support desk in Angular, on the same data and the same server
  (`react-example/server/` serves both builds), so a change in one shows in the other's live feed.
  Deployed at <https://examples.invokedb.com/angular-example>; its README says how to run it
  against the server locally (`ng serve` with a proxy).
- `mcp-example/`: a TypeScript command-line script where Claude answers questions about your
  tables through InvokeDB's MCP server (the Claude API's MCP connector) and prints every tool
  call it made. Read-only unless `--write`; its README has the setup and questions to try.
- `sample-data/`: made-up example data. `node examples/sample-data/generate.mjs` regenerates the CSVs (the
  output is the same on every run). All names, addresses and wineries are invented, phone
  numbers use the fictional 555-01xx range and emails use example.com.
- `sample-data/test/`: made-up order CSVs of three sizes for testing uploads and large grids
  (`orders_small` 100 rows, `orders_medium` 5,000, `orders_large` 50,000). `setup.mjs` doesn't
  load them. `node examples/sample-data/test/generate.mjs` regenerates them.
- `setup.mjs`: loads the CSVs into a running InvokeDB as tables (`todo`, `contacts`,
  `wine_reviews`) and sets their column types and indexes, for trying the clients (`example.py`
  uses them) and for `npm run db:demo`. It writes no config and keeps no key: make one on the
  Account page. Its options (`--email`, `--password`, `--base`, `--replace`) are described at
  the top of the file. (Until #396 it also wrote the old Angular example's key config; that app
  became the support desk, which uses `react-example/setup.mjs`'s tables instead.)

Quick start (from the repo root, with `npm run dev` running):

```sh
node examples/setup.mjs
INVOKEDB_API_KEY=<a key from the Account page> python3 examples/python-example/example.py
```

Each example has its own `node_modules`, and the JavaScript ones keep their own prettier style,
so they're listed in the root `.prettierignore`.

When you change them:

- Don't publish the clients to npm or PyPI unless the owner asks.
- Keep the old `/react-demo` paths working, `/react-demo/webhook` above all: the live webhook is
  registered there, and InvokeDB's sender follows no redirects (`deploy/README.md`, "Example apps").
- The two desks share one server, one image and one demo account, so check both.
- The Angular app's build lints first (`prebuild`), and the shared client's runs its tests
  (`postbuild`). The Angular CLI needs Node 22.22.3+ or 24.15+.
- `mcp-example`'s tests never call Claude or InvokeDB. Keep it that way.

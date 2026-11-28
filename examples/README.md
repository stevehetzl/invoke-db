# Examples

- `node-example/`: the JavaScript/TypeScript client for the InvokeDB API (npm `invokedb`).
- `python-example/`: the Python client for the same API (standard library only, typed, not on
  PyPI), with `example.py` and tests (`python3 -m unittest discover -s tests`, offline; set
  `INVOKEDB_TEST_BASE` to also run them against a backend).
- `angular-example/`: an Angular app (to-do list, contacts, wine reviews) built on the client.
- `react-demo/`: a support desk in React (tickets, a kanban, linked customers and comments, and
  a live activity feed driven by webhooks), with a small Node server that holds the API key.
  Deployed at <https://examples.invokedb.com/react-demo>; its README says how to run it and how
  it's set up (`react-demo/setup.mjs`).
- `mcp-example/`: a TypeScript command-line script where Claude answers questions about your
  tables through InvokeDB's MCP server (the Claude API's MCP connector) and prints every tool
  call it made. Read-only unless `--write`; its README has the setup and questions to try.
- `data/`: made-up example data. `node examples/data/generate.mjs` regenerates the CSVs (the
  output is the same on every run). All names, addresses and wineries are invented, phone
  numbers use the fictional 555-01xx range and emails use example.com.
- `data/test/`: made-up order CSVs of three sizes for testing uploads and large grids
  (`orders_small` 100 rows, `orders_medium` 5,000, `orders_large` 50,000). `setup.mjs` doesn't
  load them. `node examples/data/test/generate.mjs` regenerates them.
- `setup.mjs`: loads the CSVs into a running InvokeDB as tables, sets column types and
  indexes, and writes the Angular app's API key config. Its options (`--email`, `--password`,
  `--base`, `--replace`) are described at the top of the file.

Quick start (from the repo root, with `npm run dev` running):

```sh
node examples/setup.mjs
cd examples/angular-example && npm install && npm start
```

Each example has its own `node_modules`, and the JavaScript ones keep their own prettier style,
so they're listed in the root `.prettierignore`.

# Claude on your tables (MCP example)

A small command-line script in TypeScript: you ask a question about your InvokeDB tables,
**Claude** answers it by using InvokeDB's **MCP server**, and the script prints the answer and
**every tool call Claude made** (tool, arguments, a short result), so you can see how an agent
works with the tables.

It uses the Claude API's [MCP connector](https://platform.claude.com/docs/en/agents-and-tools/mcp-connector):
the request names InvokeDB's MCP server (`https://api.invokedb.com/mcp`) and your InvokeDB API
key, and Anthropic's servers call InvokeDB directly. The script has no tool loop of its own;
it's one `client.beta.messages.create` call per question (`src/request.ts`):

```ts
client.beta.messages.create({
  model: 'claude-opus-5-5',
  max_tokens: 8000,
  betas: ['mcp-client-2025-11-20', 'server-side-fallback-2026-07-01'],
  fallbacks: 'default',
  mcp_servers: [
    {
      type: 'url',
      url: 'https://api.invokedb.com/mcp',
      name: 'invokedb',
      authorization_token: process.env.INVOKEDB_API_KEY
    }
  ],
  tools: [
    {
      type: 'mcp_toolset',
      mcp_server_name: 'invokedb',
      // Only the read tools (and with --write, the row tools) are turned on
      default_config: { enabled: false },
      configs: { list_tables: { enabled: true } /* … */ }
    }
  ],
  messages: [{ role: 'user', content: 'How many urgent tickets are open?' }]
});
```

The answer's `mcp_tool_use` and `mcp_tool_result` blocks are the calls Anthropic made to
InvokeDB; `src/print.ts` prints them. A refusal (`stop_reason: "refusal"`) is reported instead
of an answer.

## Setup

You need Node 22.12 or later, and two keys, both read from the environment (never from the
code, and never printed):

- `ANTHROPIC_API_KEY`: a Claude API key from the [Claude Console](https://platform.claude.com/)
  (or any other credential the Anthropic SDK reads).
- `INVOKEDB_API_KEY`: an InvokeDB API key. In the app, open the
  [Account page → API keys](https://invokedb.com/db/account?section=api-keys), click
  **New key**, choose **Read only** (or **Read and write** for `--write`), optionally limit it
  to some tables, and copy it: it's shown only once.
- `INVOKEDB_BASE` (optional): InvokeDB's address, `https://api.invokedb.com` by default.
  Anthropic's servers make the MCP calls, so it must be reachable from the internet over
  HTTPS; a local backend won't work.

```sh
cd examples/mcp-example
npm install
export ANTHROPIC_API_KEY=...
export INVOKEDB_API_KEY=...
npm run ask -- "How many urgent tickets are open, and for which customers?"
```

`npm run ask` compiles the script (`tsc`) and runs `dist/src/cli.js`. `--interactive` (or
`-i`) asks several questions in one conversation; an empty line, `exit` or Ctrl-D ends it.

## Questions to try

It works on any account the key can read. The suggested data is the
[support desk's](../react-example) (Customers, Tickets, Comments), the same as the hosted demo:
run `react-example/setup.mjs` against your account to load it.

- "How many urgent tickets are open, and for which customers?"
- "Which customer has the most tickets waiting on them?"
- "What are people commenting about most this month?"

With `--write` and a read-write key:

```sh
npm run ask -- --write "Close every ticket about two-factor codes and add a comment saying it's fixed"
```

## Read only by default

With a **Read only** key, InvokeDB's MCP server only offers its read tools (`list_tables`,
`describe_table`, `query_rows`, `count_rows`, `aggregate_rows`, `list_views`, `query_view`). The script also turns
on only those in the request, so even a read-write key can't change anything unless you pass
`--write`, which adds `create_rows`, `update_rows` and `delete_rows` (and needs a
**Read and write** key). The tools that make or change tables and columns (`create_table`,
`add_columns`, `create_folder`, `rename_table`, `move_table`, `update_columns`, `delete_columns`) are never
offered. Every change is in the table's **History** under the key's
name.

## What a run prints

```
InvokeDB MCP server: https://api.invokedb.com/mcp (read only)
> How many urgent tickets are open, and for which customers?

→ list_tables {}
  ← { "tables": [ { "name": "Customers", "folder": null, "columns": [ …
→ query_rows {"table":"Tickets","filters":[{"field":"priority","op":"eq","value":"urgent"},…
  ← { "rows": [ { "_id": "…", "number": 1042, "title": "Two-factor codes not arriving", …

There are 3 urgent open tickets: #1042 and #1057 for Brightwater Labs, and #1061 for
Kestrel & Co.

(2 tool calls, model claude-opus-5-5)
```

`→` is a call (the tool and its arguments), `←` its result, cut to one short line, and
`✗ error:` a tool error (for example a table the key can't see). The tool listing the connector
fetches isn't printed.

## Cost

Each question is a normal Claude API call, billed to your Anthropic account at the model's
price: the tool results Claude reads count as input tokens, so a question that reads many rows
costs more. On the InvokeDB side, each tool call counts as one API call on your plan.

## Code and tests

- `src/args.ts`: the arguments and the environment.
- `src/request.ts`: builds the request (both halves of the connector, the betas, the tools).
- `src/print.ts`: prints tool calls, results and the answer; reports refusals.
- `src/cli.ts`: the command line and the conversation.

`npm test` runs the unit tests (`node:test`) on the request and on printing a recorded response;
no test calls Claude or InvokeDB. `npm run lint` runs ESLint.

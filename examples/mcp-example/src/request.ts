// Builds the Messages API request. Anthropic's servers connect to InvokeDB's MCP server
// themselves (the MCP connector), so this request is all the script sends: no tool loop here.
import type Anthropic from '@anthropic-ai/sdk';

type Params = Anthropic.Beta.Messages.MessageCreateParamsNonStreaming;
type MessageParam = Anthropic.Beta.Messages.BetaMessageParam;

export const MODEL = 'claude-opus-5-5';
export const MAX_TOKENS = 8000;
export const SERVER_NAME = 'invokedb';

// The MCP connector, and server-side fallback (`fallbacks: 'default'`) if Opus declines.
export const BETAS = ['mcp-client-2025-11-20', 'server-side-fallback-2026-07-01'];

// The tools a read-only key gets from InvokeDB's MCP server, and what `--write` adds. Only
// these are turned on, so a read-write key stays read-only without `--write`, and the
// tools that make or change tables and columns (create_table, add_columns, create_folder,
// rename_table, move_table, update_columns, delete_columns) are never offered.
export const READ_TOOLS = [
  'list_tables',
  'describe_table',
  'query_rows',
  'count_rows',
  'aggregate_rows',
  'list_views',
  'query_view'
];
export const WRITE_TOOLS = ['create_rows', 'update_rows', 'delete_rows'];

export interface RequestOptions {
  /** InvokeDB's address, e.g. https://api.invokedb.com (the MCP server is at /mcp) */
  base: string;
  /** The InvokeDB API key: goes only in the MCP server's authorization_token */
  invokedbKey: string;
  /** Let Claude create, update and delete rows (needs a read-write key) */
  write: boolean;
  /** The conversation so far, ending with the user's question */
  messages: MessageParam[];
}

export function mcpUrl(base: string): string {
  return `${base.replace(/\/+$/, '')}/mcp`;
}

export function tools(write: boolean): string[] {
  return write ? [...READ_TOOLS, ...WRITE_TOOLS] : [...READ_TOOLS];
}

export function systemPrompt(write: boolean): string {
  return [
    "You answer questions about the user's InvokeDB tables, using the invokedb MCP tools.",
    'Look at the tables and their columns first, then query; count rather than fetch when only',
    'a number is needed. Base every answer on what the tools returned, and say so if the data',
    "doesn't answer the question.",
    write
      ? 'You may create, update and delete rows when the user asks for it. Say exactly which rows you changed.'
      : 'You can only read: if asked to change data, say that this run is read-only (rerun with --write).',
    'Answer briefly, in plain text.'
  ].join(' ');
}

export function buildRequest(opts: RequestOptions): Params {
  const enabled = tools(opts.write);
  return {
    model: MODEL,
    max_tokens: MAX_TOKENS,
    betas: BETAS,
    fallbacks: 'default',
    system: systemPrompt(opts.write),
    mcp_servers: [
      {
        type: 'url',
        url: mcpUrl(opts.base),
        name: SERVER_NAME,
        authorization_token: opts.invokedbKey
      }
    ],
    tools: [
      {
        type: 'mcp_toolset',
        mcp_server_name: SERVER_NAME,
        default_config: { enabled: false },
        configs: Object.fromEntries(enabled.map(name => [name, { enabled: true }]))
      }
    ],
    messages: opts.messages
  };
}

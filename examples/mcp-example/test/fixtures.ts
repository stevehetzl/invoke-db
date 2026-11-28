// A recorded-style response (made up, in the shape the Messages API answers with the MCP
// connector) for the printer's tests. No test calls Claude or InvokeDB.
import type Anthropic from '@anthropic-ai/sdk';

type Message = Anthropic.Beta.Messages.BetaMessage;

const tables = JSON.stringify(
  {
    tables: [
      { name: 'Customers', rows: 40 },
      { name: 'Tickets', rows: 120 },
      { name: 'Comments', rows: 310 }
    ]
  },
  null,
  2
);

export const answered = {
  id: 'msg_test',
  type: 'message',
  role: 'assistant',
  model: 'claude-opus-5-5',
  stop_reason: 'end_turn',
  stop_details: null,
  stop_sequence: null,
  content: [
    {
      type: 'mcp_tool_listing',
      mcp_server_name: 'invokedb',
      tools: [{ name: 'list_tables' }, { name: 'count_rows' }]
    },
    { type: 'text', text: "I'll look at the tables first." },
    {
      type: 'mcp_tool_use',
      id: 'mcptoolu_1',
      name: 'list_tables',
      server_name: 'invokedb',
      input: {}
    },
    {
      type: 'mcp_tool_result',
      tool_use_id: 'mcptoolu_1',
      is_error: false,
      content: [{ type: 'text', text: tables, citations: null }]
    },
    {
      type: 'mcp_tool_use',
      id: 'mcptoolu_2',
      name: 'count_rows',
      server_name: 'invokedb',
      input: {
        table: 'Tickets',
        filters: [
          { field: 'priority', op: 'eq', value: 'urgent' },
          { field: 'status', op: 'eq', value: 'open' }
        ]
      }
    },
    {
      type: 'mcp_tool_result',
      tool_use_id: 'mcptoolu_2',
      is_error: false,
      content: '{"count": 3}'
    },
    {
      type: 'mcp_tool_use',
      id: 'mcptoolu_3',
      name: 'query_rows',
      server_name: 'invokedb',
      input: { table: 'Tikets' }
    },
    {
      type: 'mcp_tool_result',
      tool_use_id: 'mcptoolu_3',
      is_error: true,
      content: [{ type: 'text', text: 'No table named Tikets', citations: null }]
    },
    { type: 'text', text: 'There are **3** urgent open tickets.', citations: null }
  ],
  usage: { input_tokens: 1000, output_tokens: 100 }
} as unknown as Message;

export const refused = {
  ...answered,
  stop_reason: 'refusal',
  stop_details: { type: 'refusal', category: 'cyber', explanation: null },
  content: []
} as unknown as Message;

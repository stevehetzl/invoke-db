#!/usr/bin/env node
// Asks Claude about your InvokeDB tables and prints the answer and every MCP tool call it made.
// See README.md. Keys come from the environment and are never printed.
import { createInterface } from 'node:readline/promises';
import Anthropic from '@anthropic-ai/sdk';
import { parseArgs, readSettings, USAGE, type Settings } from './args.js';
import { formatBlocks, redact, stopProblem, toolCallCount } from './print.js';
import { buildRequest } from './request.js';

type MessageParam = Anthropic.Beta.Messages.BetaMessageParam;

// A long turn may come back as `pause_turn`; sending it back as is lets Claude go on
const MAX_CONTINUATIONS = 5;

/**
 * Asks one question in the conversation and prints what happened. Returns false if there's
 * no answer (a refusal, a cut-off), and then leaves the conversation as it was.
 */
async function ask(
  client: Anthropic,
  settings: Settings,
  write: boolean,
  messages: MessageParam[],
  question: string
): Promise<boolean> {
  const turn: MessageParam[] = [...messages, { role: 'user', content: question }];
  let calls = 0;
  for (let i = 0; i <= MAX_CONTINUATIONS; i++) {
    const response = await client.beta.messages.create(
      buildRequest({
        base: settings.base,
        invokedbKey: settings.invokedbKey,
        write,
        messages: turn
      })
    );
    const problem = stopProblem(response);
    if (problem) {
      console.error(problem);
      return false;
    }
    for (const line of formatBlocks(response.content)) console.log(line);
    calls += toolCallCount(response.content);
    // Sent back unchanged (the tool listing and fallback blocks included)
    turn.push({
      role: 'assistant',
      content: response.content as Anthropic.Beta.Messages.BetaContentBlockParam[]
    });
    if (response.stop_reason !== 'pause_turn') {
      console.log(`\n(${calls} tool call${calls === 1 ? '' : 's'}, model ${response.model})`);
      messages.splice(0, messages.length, ...turn);
      return true;
    }
  }
  console.error('Claude was still working after several continuations; try a narrower question.');
  return false;
}

async function main(): Promise<number> {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`${(err as Error).message}\n\n${USAGE}`);
    return 2;
  }
  if (args.help) {
    console.log(USAGE);
    return 0;
  }
  let settings: Settings;
  try {
    settings = readSettings(process.env);
  } catch (err) {
    console.error((err as Error).message);
    return 2;
  }
  const secrets = [settings.invokedbKey, process.env.ANTHROPIC_API_KEY ?? ''];
  const client = new Anthropic();
  const messages: MessageParam[] = [];
  console.error(
    `InvokeDB MCP server: ${settings.base}/mcp (${args.write ? 'read and write' : 'read only'})`
  );

  const run = async (question: string): Promise<boolean> => {
    try {
      return await ask(client, settings, args.write, messages, question);
    } catch (err) {
      const status = err instanceof Anthropic.APIError && err.status ? ` (${err.status})` : '';
      console.error(redact(`Request failed${status}: ${(err as Error).message}`, secrets));
      return false;
    }
  };

  if (args.question) {
    console.log(`> ${args.question}\n`);
    const ok = await run(args.question);
    if (!args.interactive) return ok ? 0 : 1;
  }
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  rl.setPrompt('\n> ');
  rl.prompt();
  // Ends on an empty line, "exit", or the end of the input (Ctrl-D)
  for await (const line of rl) {
    const question = line.trim();
    if (!question || question === 'exit' || question === 'quit') break;
    console.log();
    await run(question);
    rl.prompt();
  }
  rl.close();
  return 0;
}

main().then(
  code => process.exit(code),
  err => {
    console.error(err);
    process.exit(1);
  }
);

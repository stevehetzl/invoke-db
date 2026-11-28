// Command-line arguments and settings from the environment.

export const USAGE = `Usage: npm run ask -- [--write] "your question"
       npm run ask -- [--write] --interactive

Asks Claude a question about your InvokeDB tables, through InvokeDB's MCP server, and prints
the answer and every tool call Claude made.

  --interactive, -i   ask several questions in one conversation (an empty line or "exit" ends it)
  --write             also let Claude create, update and delete rows (needs a read-write key)
  --help, -h          show this

Environment:
  ANTHROPIC_API_KEY   your Claude API key (or any credential the Anthropic SDK reads)
  INVOKEDB_API_KEY    an InvokeDB API key (Account page → API keys; read-only is enough)
  INVOKEDB_BASE       InvokeDB's address (default https://api.invokedb.com)`;

export const DEFAULT_BASE = 'https://api.invokedb.com';

export interface Args {
  question: string | null;
  interactive: boolean;
  write: boolean;
  help: boolean;
}

export function parseArgs(argv: string[]): Args {
  const args: Args = { question: null, interactive: false, write: false, help: false };
  const words: string[] = [];
  for (const arg of argv) {
    if (arg === '--interactive' || arg === '-i') args.interactive = true;
    else if (arg === '--write') args.write = true;
    else if (arg === '--help' || arg === '-h') args.help = true;
    else if (arg.startsWith('-')) throw new Error(`Unknown option: ${arg}`);
    else words.push(arg);
  }
  const question = words.join(' ').trim();
  if (question) args.question = question;
  if (!args.help && !args.question && !args.interactive) {
    throw new Error('Give a question, or --interactive');
  }
  return args;
}

export interface Settings {
  base: string;
  invokedbKey: string;
}

/** InvokeDB's address and key. The Anthropic key is left to the SDK, which reads it itself. */
export function readSettings(env: NodeJS.ProcessEnv): Settings {
  const invokedbKey = (env.INVOKEDB_API_KEY ?? '').trim();
  if (!invokedbKey) throw new Error('Set INVOKEDB_API_KEY to an InvokeDB API key');
  const base = (env.INVOKEDB_BASE ?? '').trim() || DEFAULT_BASE;
  let url: URL;
  try {
    url = new URL(base);
  } catch {
    throw new Error(`INVOKEDB_BASE isn't a URL: ${base}`);
  }
  // Anthropic's servers call it, so it has to be reachable from the internet over HTTPS
  if (url.protocol !== 'https:') throw new Error('INVOKEDB_BASE must be an https:// address');
  return { base: base.replace(/\/+$/, ''), invokedbKey };
}

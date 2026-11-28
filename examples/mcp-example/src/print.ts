// Turns a response into what the script prints: every MCP tool call Claude made (name,
// arguments, a short result) and the answer, in the order they happened.
import type Anthropic from '@anthropic-ai/sdk';

type Message = Anthropic.Beta.Messages.BetaMessage;
type ContentBlock = Anthropic.Beta.Messages.BetaContentBlock;

/** How much of a tool's result and arguments is shown */
export const RESULT_CHARS = 200;
export const INPUT_CHARS = 300;

export function shorten(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

function resultText(content: string | Array<{ text: string }>): string {
  return typeof content === 'string' ? content : content.map(c => c.text).join(' ');
}

/**
 * Why the response can't be read as an answer, or null if it can. Checked before reading
 * the content: a refusal has no answer to show.
 */
export function stopProblem(message: Pick<Message, 'stop_reason' | 'stop_details'>): string | null {
  switch (message.stop_reason) {
    case 'refusal': {
      const category = message.stop_details?.category;
      return `Claude declined to answer this question${category ? ` (${category})` : ''}.`;
    }
    case 'max_tokens':
      return 'The answer was cut off (max_tokens); ask a narrower question.';
    case 'model_context_window_exceeded':
      return 'The conversation is too long for the model; start a new one.';
    default:
      return null;
  }
}

/** The lines to print for a response's content blocks */
export function formatBlocks(content: ContentBlock[]): string[] {
  const lines: string[] = [];
  for (const block of content) {
    switch (block.type) {
      case 'mcp_tool_use':
        lines.push(`→ ${block.name} ${shorten(JSON.stringify(block.input ?? {}), INPUT_CHARS)}`);
        break;
      case 'mcp_tool_result': {
        const text = shorten(resultText(block.content), RESULT_CHARS);
        lines.push(`  ${block.is_error ? '✗ error:' : '←'} ${text || '(empty)'}`);
        break;
      }
      case 'fallback':
        lines.push(`(${block.from.model} declined; ${block.to.model} answers from here)`);
        break;
      case 'text':
        if (block.text.trim()) lines.push('', block.text.trim(), '');
        break;
      default:
        // Thinking, the MCP tool listing and other blocks aren't shown
        break;
    }
  }
  // Never two blank lines in a row, and none at the ends
  const out: string[] = [];
  for (const line of lines) {
    if (line !== '' || (out.length > 0 && out[out.length - 1] !== '')) out.push(line);
  }
  while (out[out.length - 1] === '') out.pop();
  return out;
}

/** Text with every secret in it replaced, for printing an error that might quote one */
export function redact(text: string, secrets: string[]): string {
  let out = text;
  for (const secret of secrets) {
    if (secret) out = out.split(secret).join('[redacted]');
  }
  return out;
}

/** How many MCP tool calls a response made */
export function toolCallCount(content: ContentBlock[]): number {
  return content.filter(b => b.type === 'mcp_tool_use').length;
}

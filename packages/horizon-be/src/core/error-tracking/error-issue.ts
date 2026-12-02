import { ErrorSource } from './error-tracking';

// GitHub issues for tracked errors (#477): a new error also becomes an issue in the repo, so it
// shows up on the board. One issue per fingerprint (its number is kept on the fingerprint's
// document); a repeat comments on it at most once a day and reopens it if it was closed. These
// are the pure rules; GITHUB_ISSUES_TOKEN turns it on (github-issues.ts).

export const ISSUES_REPO = 'stevehetzl/invoke-db';
// At most this many issues opened a day (UTC), across every process
export const ISSUES_PER_DAY = 5;
// At most one "seen again" comment per issue per this long
export const COMMENT_EVERY_MS = 24 * 60 * 60 * 1000;
// A claim on filing a fingerprint's issue that was never finished (the process died) can be
// taken again after this long
export const FILE_CLAIM_MS = 60 * 60 * 1000;
// Frontend reports come in through the public POST /errors, so one odd browser or a spammer
// shouldn't fill the board: they're filed only once seen this many times
export const MIN_COUNT: Record<ErrorSource, number> = { api: 1, processor: 1, frontend: 3 };
export const MAX_TITLE = 120;
export const ADMIN_SITE = 'https://invokedb.com';

/** What the issue is built from: only what the tracker stores (no account, no browser). */
export interface IssueError {
    id: string;
    source: ErrorSource;
    message: string;
    top_frame: string | null;
    route: string | null;
    page: string | null;
    status: number | null;
    count: number;
    first_seen: Date | number | null;
    last_seen: Date | number | null;
}

/** Whether an error without an issue should get one now. */
export function should_file(source: ErrorSource, count: number): boolean {
    const min = MIN_COUNT[source];
    return min !== undefined && Number(count) >= min;
}

/** The UTC day a filing counts against ("2026-12-02"). */
export const issue_day = (now: number) => new Date(now).toISOString().slice(0, 10);

/**
 * The labels: `bug`, the area and `error-report`. Never `agent`: a frontend report's text is
 * anyone's, and must not reach the implementing agent before a person has read it.
 */
export const issue_labels = (source: ErrorSource): string[] => [
    'bug',
    source === 'frontend' ? 'area:frontend' : 'area:backend',
    'error-report'
];

const one_line = (s: string) => s.replace(/\s+/g, ' ').trim();

/** `Error (<source>): <message>`, one line, at most MAX_TITLE characters. */
export function issue_title(source: ErrorSource, message: string): string {
    const title = `Error (${source}): ${one_line(message || 'Unknown error')}`;
    return title.length > MAX_TITLE ? `${title.slice(0, MAX_TITLE - 1)}…` : title;
}

const longest_run = (text: string, ch: string) => {
    let best = 0;
    let run = 0;
    for (const c of text) {
        run = c === ch ? run + 1 : 0;
        if (run > best) best = run;
    }
    return best;
};

/** Text as a fenced code block whose fence no backtick run inside can close. */
export function code_block(text: string): string {
    const fence = '`'.repeat(Math.max(3, longest_run(text, '`') + 1));
    return `${fence}text\n${text}\n${fence}`;
}

/** One line as inline code whose delimiters no backtick run inside can close. */
export function inline_code(text: string): string {
    const s = one_line(text);
    const ticks = '`'.repeat(longest_run(s, '`') + 1);
    return `${ticks} ${s} ${ticks}`;
}

const iso = (d: Date | number | null) => {
    if (d == null) return 'unknown';
    const t = new Date(d).getTime();
    return Number.isFinite(t) ? new Date(t).toISOString() : 'unknown';
};

/** The admin area's page for an error. */
export function admin_error_url(site_url: string | null | undefined, id: string): string {
    const base = (site_url || ADMIN_SITE).replace(/\/+$/, '');
    return `${base}/db/admin?error=${encodeURIComponent(id)}`;
}

/**
 * The issue's body. Everything that came from the error (message, frame, route, page) is code,
 * never Markdown, so a report can't format, link or mention anything.
 */
export function issue_body(error: IssueError, admin_url: string): string {
    const lines = [
        // No "#<n>" here: every issue would add a cross-reference to it
        'Error tracking recorded a new error. Read it before labelling this issue `agent`:',
        'its text may come from anyone (frontend reports are public).',
        '',
        `- **Source:** ${error.source}`
    ];
    if (error.route) lines.push(`- **Route:** ${inline_code(error.route)}`);
    if (error.page) lines.push(`- **Page:** ${inline_code(error.page)}`);
    if (error.status != null) lines.push(`- **Status:** ${Number(error.status)}`);
    lines.push(
        `- **Count:** ${Number(error.count) || 0}`,
        `- **First seen:** ${iso(error.first_seen)}`,
        `- **Last seen:** ${iso(error.last_seen)}`,
        '',
        '**Message**',
        '',
        code_block(error.message || ''),
        ''
    );
    if (error.top_frame) lines.push('**Top stack frame**', '', code_block(error.top_frame), '');
    lines.push(`Details and the latest stack: ${admin_url}`);
    return lines.join('\n');
}

/** The "seen again" comment. */
export function comment_body(count: number, last_seen: Date | number | null, reopened: boolean) {
    const lines = [
        `Seen again: **${Number(count) || 0}** times in all, last at ${iso(last_seen)}.`
    ];
    if (reopened) lines.push('', 'Reopened, since the error came back after it was closed.');
    return lines.join('\n');
}

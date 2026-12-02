import env from '@app/env';
import { ISSUES_REPO } from './error-issue';

// The GitHub REST API calls for error issues (#477), with GITHUB_ISSUES_TOKEN (a fine-grained
// token that can only write issues on the repo; optional: without it nothing is filed).

const API = 'https://api.github.com';

export function github_issues_configured() {
    return Boolean(env.GITHUB_ISSUES_TOKEN);
}

async function call(method: string, path: string, body?: unknown): Promise<any> {
    const res = await fetch(`${API}/repos/${ISSUES_REPO}${path}`, {
        method,
        headers: {
            Accept: 'application/vnd.github+json',
            Authorization: `Bearer ${env.GITHUB_ISSUES_TOKEN}`,
            'X-GitHub-Api-Version': '2022-11-28',
            'User-Agent': 'invokedb-error-tracking',
            ...(body === undefined ? {} : { 'Content-Type': 'application/json' })
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(15000)
    });
    if (!res.ok) {
        const text = (await res.text().catch(() => '')).slice(0, 300);
        throw new Error(`GitHub responded ${res.status} to ${method} ${path}: ${text}`);
    }
    return await res.json();
}

export interface GithubIssues {
    configured(): boolean;
    /** Opens an issue; answers its number. */
    create(issue: { title: string; body: string; labels: string[] }): Promise<number>;
    comment(number: number, body: string): Promise<void>;
    /** Reopens the issue if it's closed; answers whether it was. */
    reopen_if_closed(number: number): Promise<boolean>;
}

export const github_issues: GithubIssues = {
    configured: github_issues_configured,
    async create(issue) {
        const res = await call('POST', '/issues', issue);
        const number = Number(res && res.number);
        if (!Number.isInteger(number) || number < 1) throw new Error('GitHub sent no issue number');
        return number;
    },
    async comment(number, body) {
        await call('POST', `/issues/${number}/comments`, { body });
    },
    async reopen_if_closed(number) {
        const issue = await call('GET', `/issues/${number}`);
        if (!issue || issue.state !== 'closed') return false;
        await call('PATCH', `/issues/${number}`, { state: 'open' });
        return true;
    }
};

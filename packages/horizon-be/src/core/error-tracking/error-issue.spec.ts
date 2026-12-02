import env from '@app/env';
import {
    MAX_TITLE,
    admin_error_url,
    code_block,
    comment_body,
    inline_code,
    issue_body,
    issue_day,
    issue_labels,
    issue_title,
    should_file
} from './error-issue';
import { github_issues } from './github-issues';

describe('error issues (#477)', () => {
    it('files backend errors at once and frontend ones from the third time', () => {
        expect(should_file('api', 1)).toBe(true);
        expect(should_file('processor', 1)).toBe(true);
        expect(should_file('frontend', 2)).toBe(false);
        expect(should_file('frontend', 3)).toBe(true);
    });

    it('labels by area, never agent', () => {
        expect(issue_labels('api')).toEqual(['bug', 'area:backend', 'error-report']);
        expect(issue_labels('frontend')).toEqual(['bug', 'area:frontend', 'error-report']);
    });

    it('builds a one-line title of at most MAX_TITLE characters', () => {
        expect(issue_title('api', 'boom\n  now')).toBe('Error (api): boom now');
        const long = issue_title('frontend', 'x'.repeat(500));
        expect(long).toHaveLength(MAX_TITLE);
        expect(long.endsWith('…')).toBe(true);
    });

    it('fences text so nothing inside can close the block', () => {
        expect(code_block('a ``` b')).toBe('````text\na ``` b\n````');
        expect(inline_code('a `b`\nc')).toBe('`` a `b` c ``');
    });

    it('puts the message and frame in code blocks, with no account or browser', () => {
        const body = issue_body(
            {
                id: 'abc',
                source: 'frontend',
                message: '@someone [click](https://evil.example) <b>hi</b>',
                top_frame: 'f (https://invokedb.com/assets/x.js:1:2)',
                route: 'mounted hook',
                page: '/db/home',
                status: null,
                count: 3,
                first_seen: Date.UTC(2026, 11, 1),
                last_seen: new Date(Date.UTC(2026, 11, 2))
            },
            admin_error_url('https://invokedb.com/', 'abc')
        );
        expect(body).toContain('```text\n@someone [click](https://evil.example) <b>hi</b>\n```');
        expect(body).toContain('```text\nf (https://invokedb.com/assets/x.js:1:2)\n```');
        expect(body).toContain('**First seen:** 2026-12-01T00:00:00.000Z');
        expect(body).toContain('**Last seen:** 2026-12-02T00:00:00.000Z');
        expect(body).toContain('https://invokedb.com/db/admin?error=abc');
        expect(body).not.toMatch(/#\d/);
        expect(body).not.toContain('**Status:**');
    });

    it('links to invokedb.com without a site URL, and counts days in UTC', () => {
        expect(admin_error_url(undefined, 'id1')).toBe('https://invokedb.com/db/admin?error=id1');
        expect(issue_day(Date.UTC(2026, 11, 2, 23, 59))).toBe('2026-12-02');
        expect(comment_body(7, Date.UTC(2026, 11, 2), true)).toContain('Reopened');
    });
});

describe('github_issues (#477)', () => {
    const real_fetch = global.fetch;
    let calls: { url: string; init: any }[];
    let answers: { status: number; body: any }[];

    beforeEach(() => {
        env.GITHUB_ISSUES_TOKEN = 'test-token';
        calls = [];
        answers = [];
        global.fetch = jest.fn(async (url: any, init: any) => {
            calls.push({ url: String(url), init });
            const a = answers.shift() || { status: 200, body: {} };
            return new Response(JSON.stringify(a.body), { status: a.status });
        }) as any;
    });
    afterEach(() => {
        global.fetch = real_fetch;
        env.GITHUB_ISSUES_TOKEN = undefined;
    });

    it('is off without the token', () => {
        env.GITHUB_ISSUES_TOKEN = undefined;
        expect(github_issues.configured()).toBe(false);
        env.GITHUB_ISSUES_TOKEN = 'x';
        expect(github_issues.configured()).toBe(true);
    });

    it('opens an issue in the repo with the token', async () => {
        answers.push({ status: 201, body: { number: 12 } });
        const n = await github_issues.create({ title: 't', body: 'b', labels: ['bug'] });
        expect(n).toBe(12);
        expect(calls[0].url).toBe('https://api.github.com/repos/stevehetzl/invoke-db/issues');
        expect(calls[0].init.method).toBe('POST');
        expect(calls[0].init.headers.Authorization).toBe('Bearer test-token');
        expect(JSON.parse(calls[0].init.body)).toEqual({ title: 't', body: 'b', labels: ['bug'] });
    });

    it('reopens only a closed issue, and comments', async () => {
        answers.push({ status: 200, body: { state: 'open' } });
        expect(await github_issues.reopen_if_closed(5)).toBe(false);
        expect(calls).toHaveLength(1);
        answers.push({ status: 200, body: { state: 'closed' } }, { status: 200, body: {} });
        expect(await github_issues.reopen_if_closed(5)).toBe(true);
        expect(calls[2].init.method).toBe('PATCH');
        expect(JSON.parse(calls[2].init.body)).toEqual({ state: 'open' });
        await github_issues.comment(5, 'again');
        expect(calls[3].url).toMatch(/\/issues\/5\/comments$/);
    });

    it('throws on an error answer', async () => {
        answers.push({ status: 403, body: { message: 'Resource not accessible' } });
        await expect(github_issues.create({ title: 't', body: 'b', labels: [] })).rejects.toThrow(
            'GitHub responded 403'
        );
    });
});

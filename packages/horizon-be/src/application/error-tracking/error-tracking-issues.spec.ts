import { COMMENT_EVERY_MS, ISSUES_PER_DAY, issue_day } from '@app/core/error-tracking/error-issue';
import { server_event } from '@app/core/error-tracking/error-tracking';
import { ErrorTrackingService } from './error-tracking.service';

jest.mock('@app/logger', () => ({
    __esModule: true,
    default: { info: jest.fn(), warn: jest.fn(), error: jest.fn() }
}));

// GitHub issues for tracked errors (#477), against an in-memory manager that behaves like
// ErrorTrackingManager's claims, and a fake GitHub (the HTTP calls are in github-issues.spec.ts)

function setup(opts: { configured?: boolean } = {}) {
    const docs = new Map<string, any>();
    const days = new Map<string, number>();
    const manager: any = {
        record: jest.fn(async (event: any, now: number) => {
            const id = `fp-${event.source}-${event.message}`;
            let doc = docs.get(id);
            const is_new = !doc;
            if (!doc) {
                doc = { _id: id, source: event.source, first_seen: new Date(now), count: 0 };
                docs.set(id, doc);
            }
            Object.assign(doc, {
                message: event.message,
                top_frame: event.top_frame,
                route: event.route,
                page: event.page,
                status: event.status,
                account_id: event.account_id,
                user_agent: event.user_agent,
                last_seen: new Date(now)
            });
            doc.count++;
            return {
                id,
                is_new,
                stored: true,
                count: doc.count,
                issue_number: doc.issue_number ?? null
            };
        }),
        claim_alert: jest.fn(async () => true),
        claim_issue: jest.fn(async (id: string, now: number) => {
            const doc = docs.get(id);
            if (!doc || doc.issue_number || doc.issue_claimed_at) return null;
            doc.issue_claimed_at = new Date(now);
            return { ...doc };
        }),
        release_issue: jest.fn(async (id: string) => {
            const doc = docs.get(id);
            if (doc && !doc.issue_number) delete doc.issue_claimed_at;
        }),
        set_issue: jest.fn(async (id: string, number: number, now: number) => {
            const doc = docs.get(id);
            doc.issue_number = number;
            doc.issue_commented_at = new Date(now);
            delete doc.issue_claimed_at;
        }),
        claim_issue_slot: jest.fn(async (now: number) => {
            const day = issue_day(now);
            const n = days.get(day) || 0;
            if (n >= ISSUES_PER_DAY) return false;
            days.set(day, n + 1);
            return true;
        }),
        claim_issue_comment: jest.fn(async (id: string, now: number) => {
            const doc = docs.get(id);
            if (!doc || !doc.issue_number) return null;
            const last = doc.issue_commented_at?.getTime();
            if (last !== undefined && now - last < COMMENT_EVERY_MS) return null;
            doc.issue_commented_at = new Date(now);
            return { ...doc };
        })
    };
    const service = new ErrorTrackingService(manager);
    const sent: string[] = [];
    service.notify = jest.fn(async text => {
        sent.push(text);
    });
    let next_number = 100;
    const closed = new Set<number>();
    const github = {
        configured: jest.fn(() => opts.configured ?? true),
        create: jest.fn(async (_issue: any) => next_number++),
        comment: jest.fn(async (_n: number, _body: string) => undefined),
        reopen_if_closed: jest.fn(async (n: number) => closed.delete(n))
    };
    service.github = github;
    let now = Date.UTC(2026, 11, 2, 10);
    service.now = () => now;
    const advance = (ms: number) => (now += ms);
    return { service, manager, github, sent, docs, closed, advance };
}

const api_error = (message: string) => {
    const ex = new Error(message);
    ex.stack = `Error: ${message}\n    at WebFileService.get (/app/dist/web-file.js:10:5)`;
    return ex;
};

describe('ErrorTrackingService: GitHub issues', () => {
    let service: ErrorTrackingService;
    afterEach(() => service?.onModuleDestroy());

    it('opens one issue for a new backend error, with the labels and body', async () => {
        const t = setup();
        service = t.service;
        await t.service.record(
            server_event('api', api_error('Cannot read properties of undefined'), {
                route: 'GET /web-file/:id',
                status: 500,
                account_id: 42
            })
        );
        expect(t.github.create).toHaveBeenCalledTimes(1);
        const issue = t.github.create.mock.calls[0][0];
        expect(issue.title).toBe('Error (api): Cannot read properties of undefined');
        expect(issue.labels).toEqual(['bug', 'area:backend', 'error-report']);
        expect(issue.labels).not.toContain('agent');
        expect(issue.body).toContain('```text\nCannot read properties of undefined\n```');
        expect(issue.body).toContain('WebFileService.get (/app/dist/web-file.js:10:5)');
        expect(issue.body).toContain('**Status:** 500');
        expect(issue.body).toContain('**Count:** 1');
        expect(issue.body).toMatch(/\/db\/admin\?error=fp-api-/);
        expect(issue.body).not.toContain('42');
        // The Telegram alert still went out
        expect(t.sent).toHaveLength(1);
        expect([...t.docs.values()][0].issue_number).toBe(100);
    });

    it('comments on a repeat at most once a day and never opens a second issue', async () => {
        const t = setup();
        service = t.service;
        const ev = () => server_event('processor', api_error('job broke'), { route: 'job X' });
        await t.service.record(ev());
        await t.service.record(ev());
        await t.service.record(ev());
        expect(t.github.create).toHaveBeenCalledTimes(1);
        expect(t.github.comment).not.toHaveBeenCalled();

        t.advance(COMMENT_EVERY_MS);
        await t.service.record(ev());
        await t.service.record(ev());
        expect(t.github.create).toHaveBeenCalledTimes(1);
        expect(t.github.comment).toHaveBeenCalledTimes(1);
        expect(t.github.comment.mock.calls[0][0]).toBe(100);
        expect(t.github.comment.mock.calls[0][1]).toContain('**4** times');
    });

    it('reopens a closed issue when the error comes back', async () => {
        const t = setup();
        service = t.service;
        await t.service.record(server_event('api', api_error('again'), {}));
        t.closed.add(100);
        t.advance(COMMENT_EVERY_MS);
        await t.service.record(server_event('api', api_error('again'), {}));
        expect(t.github.reopen_if_closed).toHaveBeenCalledWith(100);
        expect(t.closed.has(100)).toBe(false);
        expect(t.github.comment.mock.calls[0][1]).toContain('Reopened');
        expect(t.github.create).toHaveBeenCalledTimes(1);
    });

    it('files a frontend error only once its count reaches 3', async () => {
        const t = setup();
        service = t.service;
        const report = { message: 'x is not a function', page: '/db/home?secret=1' };
        await t.service.record_client(report, 'Mozilla/5.0', 7);
        await t.service.record_client(report, 'Mozilla/5.0', 7);
        expect(t.github.create).not.toHaveBeenCalled();
        await t.service.record_client(report, 'Mozilla/5.0', 7);
        expect(t.github.create).toHaveBeenCalledTimes(1);
        const issue = t.github.create.mock.calls[0][0];
        expect(issue.labels).toEqual(['bug', 'area:frontend', 'error-report']);
        expect(issue.body).toContain('**Page:** ` /db/home `');
        expect(issue.body).not.toContain('Mozilla');
        await t.service.record_client(report, 'Mozilla/5.0', 7);
        expect(t.github.create).toHaveBeenCalledTimes(1);
    });

    it(`opens at most ${ISSUES_PER_DAY} issues a day, still storing and alerting the rest`, async () => {
        const t = setup();
        service = t.service;
        for (let i = 0; i < ISSUES_PER_DAY + 3; i++) {
            await t.service.record(server_event('api', api_error(`boom ${'x'.repeat(i)}`), {}));
        }
        expect(t.github.create).toHaveBeenCalledTimes(ISSUES_PER_DAY);
        expect(t.manager.record).toHaveBeenCalledTimes(ISSUES_PER_DAY + 3);
        expect(t.sent).toHaveLength(ISSUES_PER_DAY + 3);
        // The ones left out aren't claimed for good: the next day, a repeat files one
        t.advance(COMMENT_EVERY_MS);
        await t.service.record(server_event('api', api_error(`boom ${'x'.repeat(5)}`), {}));
        expect(t.github.create).toHaveBeenCalledTimes(ISSUES_PER_DAY + 1);
    });

    it('logs and swallows a GitHub failure, keeping the record and the alert', async () => {
        const t = setup();
        service = t.service;
        t.github.create.mockRejectedValueOnce(new Error('GitHub responded 502'));
        await expect(
            t.service.record(server_event('api', api_error('flaky'), {}))
        ).resolves.toBeUndefined();
        expect(t.sent).toHaveLength(1);
        const doc = [...t.docs.values()][0];
        expect(doc.count).toBe(1);
        expect(doc.issue_number).toBeUndefined();
        expect(doc.issue_claimed_at).toBeUndefined();
        // A later occurrence tries again
        await t.service.record(server_event('api', api_error('flaky'), {}));
        expect(doc.issue_number).toBe(100);
    });

    it('does nothing with GitHub without GITHUB_ISSUES_TOKEN', async () => {
        const t = setup({ configured: false });
        service = t.service;
        for (let i = 0; i < 4; i++) {
            await t.service.record(server_event('api', api_error('quiet'), {}));
            await t.service.record_client({ message: 'quiet' }, null, null);
        }
        expect(t.github.create).not.toHaveBeenCalled();
        expect(t.manager.claim_issue).not.toHaveBeenCalled();
        expect(t.manager.claim_issue_slot).not.toHaveBeenCalled();
        expect(t.sent).toHaveLength(2);
    });
});

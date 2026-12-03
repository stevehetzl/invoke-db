import { createHash } from 'node:crypto';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import {
    ApiKeyScope,
    MAX_KEY_NAME,
    MAX_KEY_ORIGINS,
    MAX_KEY_TABLES,
    REVOKED_KEPT_DAYS,
    MAX_KEY_BURST,
    MAX_KEY_RATE,
    MIN_KEY_RATE,
    assert_key_allows,
    default_burst,
    hash_api_key,
    key_prefix,
    key_rate_limit,
    key_refusal,
    origin_allowed,
    parse_new_key,
    revoked_cutoff,
    should_touch_last_used,
    to_origin
} from './api-key-rules';

const KEY = 'fmh99QgCYnufhYDuAYSgpPblGAYgEWi7';
const scope = (over: Partial<ApiKeyScope> = {}): ApiKeyScope => ({
    key_id: 1,
    access: 'read_write',
    table_ids: null,
    rate_limit: null,
    ...over
});

describe('hash_api_key', () => {
    it('is the hex SHA-256 of the key, as the migration computes it in Postgres', () => {
        expect(hash_api_key(KEY)).toBe(createHash('sha256').update(KEY).digest('hex'));
        expect(hash_api_key(KEY)).toMatch(/^[0-9a-f]{64}$/);
    });

    it('differs for different keys and never contains the key', () => {
        expect(hash_api_key(KEY)).not.toBe(hash_api_key(KEY.slice(0, -1) + 'x'));
        expect(hash_api_key(KEY)).not.toContain(KEY);
    });
});

describe('key_prefix', () => {
    it('is the first 6 characters', () => {
        expect(key_prefix(KEY)).toBe('fmh99Q');
    });
});

describe('parse_new_key', () => {
    it('takes a name, an access and no tables (every table)', () => {
        expect(parse_new_key({ name: '  Website ', access: 'read' })).toEqual({
            name: 'Website',
            access: 'read',
            table_ids: null,
            permissions: null,
            allowed_origins: null,
            rate_limit: null
        });
        expect(parse_new_key({ name: 'x', access: 'read_write', table_ids: null }).table_ids).toBe(
            null
        );
    });

    it('takes a list of table ids, once each', () => {
        const key = parse_new_key({ name: 'x', access: 'read', table_ids: [3, '4', 3] });
        expect(key.table_ids).toEqual([3, 4]);
    });

    it.each([
        [undefined],
        [{}],
        [{ name: '', access: 'read' }],
        [{ name: '   ', access: 'read' }],
        [{ name: 'x'.repeat(MAX_KEY_NAME + 1), access: 'read' }],
        [{ name: 'x', access: 'admin' }],
        [{ name: 'x' }],
        [{ name: 'x', access: 'read', table_ids: 3 }],
        [{ name: 'x', access: 'read', table_ids: [] }],
        [{ name: 'x', access: 'read', table_ids: ['a'] }],
        [{ name: 'x', access: 'read', table_ids: [1.5] }],
        [{ name: 'x', access: 'read', table_ids: [0] }],
        [{ name: 'x', access: 'read', table_ids: [-2] }],
        [
            {
                name: 'x',
                access: 'read',
                table_ids: Array.from({ length: MAX_KEY_TABLES + 1 }, (_, i) => i + 1)
            }
        ]
    ])('refuses %j', body => {
        expect(() => parse_new_key(body)).toThrow(BadRequestException);
    });
});

describe('parse_new_key: rate limit (#216)', () => {
    const base = { name: 'x', access: 'read' };

    it('has none by default, or when both fields are blank', () => {
        expect(parse_new_key(base).rate_limit).toBeNull();
        expect(
            parse_new_key({ ...base, rate_limit_per_second: null, rate_limit_burst: '' }).rate_limit
        ).toBeNull();
    });

    it('takes a rate and a burst', () => {
        expect(
            parse_new_key({ ...base, rate_limit_per_second: 5, rate_limit_burst: 20 }).rate_limit
        ).toEqual({ per_second: 5, burst: 20 });
        expect(
            parse_new_key({ ...base, rate_limit_per_second: '0.5', rate_limit_burst: '1' })
                .rate_limit
        ).toEqual({ per_second: 0.5, burst: 1 });
    });

    it('gives two seconds of burst when none is given, at least one', () => {
        expect(parse_new_key({ ...base, rate_limit_per_second: 5 }).rate_limit).toEqual({
            per_second: 5,
            burst: 10
        });
        expect(parse_new_key({ ...base, rate_limit_per_second: 0.1 }).rate_limit?.burst).toBe(1);
        expect(default_burst(MAX_KEY_RATE)).toBeLessThanOrEqual(MAX_KEY_BURST);
    });

    it.each([
        [{ rate_limit_per_second: 0 }],
        [{ rate_limit_per_second: -1 }],
        [{ rate_limit_per_second: MIN_KEY_RATE / 2 }],
        [{ rate_limit_per_second: MAX_KEY_RATE + 1 }],
        [{ rate_limit_per_second: 'fast' }],
        [{ rate_limit_per_second: true }],
        [{ rate_limit_per_second: Infinity }],
        [{ rate_limit_burst: 5 }],
        [{ rate_limit_per_second: 1, rate_limit_burst: 0 }],
        [{ rate_limit_per_second: 1, rate_limit_burst: 1.5 }],
        [{ rate_limit_per_second: 1, rate_limit_burst: MAX_KEY_BURST + 1 }],
        [{ rate_limit_per_second: 1, rate_limit_burst: true }]
    ])('refuses %j', over => {
        expect(() => parse_new_key({ ...base, ...over })).toThrow(BadRequestException);
    });
});

describe('key_rate_limit', () => {
    it('is null without a rate', () => {
        expect(key_rate_limit(null, null)).toBeNull();
        expect(key_rate_limit(undefined, 5)).toBeNull();
        expect(key_rate_limit(0, 5)).toBeNull();
    });

    it('reads the stored columns, with the default burst when it is missing', () => {
        expect(key_rate_limit(2, 7)).toEqual({ per_second: 2, burst: 7 });
        expect(key_rate_limit('2', null)).toEqual({ per_second: 2, burst: 4 });
    });
});

describe('key_refusal / assert_key_allows', () => {
    it('lets a read-write key for every table do anything', () => {
        expect(key_refusal(scope(), 7, false)).toBeNull();
        expect(key_refusal(scope(), 7, true)).toBeNull();
        expect(() => assert_key_allows(scope(), 7, true)).not.toThrow();
    });

    it('lets a read-only key read but not write', () => {
        const ro = scope({ access: 'read' });
        expect(key_refusal(ro, 7, false)).toBeNull();
        expect(key_refusal(ro, 7, true)).toBe('read_only');
        expect(() => assert_key_allows(ro, 7, true)).toThrow(ForbiddenException);
        expect(() => assert_key_allows(ro, 7)).not.toThrow();
    });

    it('limits a table-scoped key to its tables', () => {
        const some = scope({ table_ids: [3, 4] });
        expect(key_refusal(some, 3, true)).toBeNull();
        expect(key_refusal(some, 4, false)).toBeNull();
        expect(key_refusal(some, 5, false)).toBe('table');
        expect(key_refusal(some, '3' as any, false)).toBeNull();
        expect(() => assert_key_allows(some, 5)).toThrow(ForbiddenException);
    });

    it('refuses a write on another table for a read-only scoped key', () => {
        expect(key_refusal(scope({ access: 'read', table_ids: [3] }), 5, true)).not.toBeNull();
    });

    it('refuses a caller without a key scope', () => {
        expect(() => assert_key_allows(undefined, 3)).toThrow(ForbiddenException);
    });
});

describe('app keys: permissions per table (#486)', () => {
    const app = scope({
        access: 'app',
        table_ids: [3, 4, 5],
        permissions: [
            { table_id: 3, read: true, add: false },
            { table_id: 4, read: false, add: true },
            { table_id: 5, read: true, add: true }
        ]
    });

    it('a read table can be read but not added to', () => {
        expect(key_refusal(app, 3, 'read')).toBeNull();
        expect(key_refusal(app, 3, 'add')).toBe('no_add');
    });

    it('an add-only table takes rows but can not be read', () => {
        expect(key_refusal(app, 4, 'add')).toBeNull();
        expect(key_refusal(app, 4, 'read')).toBe('no_read');
        expect(key_refusal(app, 4, false)).toBe('no_read');
        expect(() => assert_key_allows(app, 4)).toThrow(/add rows to this table but not read/);
        // Its columns are not its rows
        expect(key_refusal(app, 4, 'describe')).toBeNull();
    });

    it('a read + add table can be read and added to', () => {
        expect(key_refusal(app, 5, 'read')).toBeNull();
        expect(key_refusal(app, 5, 'add')).toBeNull();
        expect(() => assert_key_allows(app, 5, 'add')).not.toThrow();
    });

    it('never updates or deletes, and reaches no other table', () => {
        for (const id of [3, 4, 5]) {
            expect(key_refusal(app, id, 'change')).toBe('app_change');
            expect(key_refusal(app, id, true)).toBe('app_change');
        }
        expect(key_refusal(app, 6, 'read')).toBe('table');
        expect(key_refusal(app, 6, 'describe')).toBe('table');
        expect(() => assert_key_allows(app, 5, 'change')).toThrow(ForbiddenException);
    });

    it('an app key without permissions reaches nothing', () => {
        expect(key_refusal(scope({ access: 'app', table_ids: [3] }), 3, 'read')).toBe('table');
    });

    it('add is a write for read and read_write keys', () => {
        expect(key_refusal(scope({ access: 'read' }), 3, 'add')).toBe('read_only');
        expect(key_refusal(scope({ access: 'read' }), 3, 'describe')).toBeNull();
        expect(key_refusal(scope(), 3, 'add')).toBeNull();
        expect(key_refusal(scope(), 3, 'change')).toBeNull();
    });
});

describe("managing a table's webhooks (#494)", () => {
    it('a read-write key may, on the tables it reaches', () => {
        expect(key_refusal(scope(), 3, 'webhooks')).toBeNull();
        expect(key_refusal(scope({ table_ids: [3] }), 3, 'webhooks')).toBeNull();
        expect(key_refusal(scope({ table_ids: [3] }), 4, 'webhooks')).toBe('table');
    });

    it('a read-only key may not', () => {
        expect(key_refusal(scope({ access: 'read' }), 3, 'webhooks')).toBe('read_only');
        expect(() => assert_key_allows(scope({ access: 'read' }), 3, 'webhooks')).toThrow(
            ForbiddenException
        );
    });

    it('an app key may not, even on a table it can add to', () => {
        const app = scope({
            access: 'app',
            table_ids: [5],
            permissions: [{ table_id: 5, read: true, add: true }]
        });
        expect(key_refusal(app, 5, 'webhooks')).toBe('app_webhooks');
        expect(() => assert_key_allows(app, 5, 'webhooks')).toThrow(/can't manage webhooks/);
    });
});

describe('parse_new_key: app keys (#486)', () => {
    const base = { name: 'Guestbook', access: 'app' };

    it('takes permissions per table, and its tables are theirs', () => {
        const key = parse_new_key({
            ...base,
            permissions: [
                { table_id: 3, read: true, add: true },
                { table_id: '4', add: true }
            ]
        });
        expect(key.access).toBe('app');
        expect(key.permissions).toEqual([
            { table_id: 3, read: true, add: true },
            { table_id: 4, read: false, add: true }
        ]);
        expect(key.table_ids).toEqual([3, 4]);
    });

    it('refuses an app key without permissions, or with table_ids', () => {
        expect(() => parse_new_key(base)).toThrow(/permissions/);
        expect(() => parse_new_key({ ...base, permissions: [] })).toThrow(/permissions/);
        expect(() =>
            parse_new_key({ ...base, table_ids: [3], permissions: [{ table_id: 3, read: true }] })
        ).toThrow(/not table_ids/);
    });

    it('refuses a table allowed nothing, listed twice, or a permission it does not know', () => {
        expect(() => parse_new_key({ ...base, permissions: [{ table_id: 3 }] })).toThrow(
            /read, add or both/
        );
        expect(() =>
            parse_new_key({
                ...base,
                permissions: [
                    { table_id: 3, read: true },
                    { table_id: 3, add: true }
                ]
            })
        ).toThrow(/once/);
        expect(() =>
            parse_new_key({ ...base, permissions: [{ table_id: 3, read: true, update: true }] })
        ).toThrow(/Unknown permission key: update/);
        expect(() =>
            parse_new_key({ ...base, permissions: [{ table_id: 3, read: 'yes' }] })
        ).toThrow(/true or false/);
        expect(() =>
            parse_new_key({ ...base, permissions: [{ table_id: 0, read: true }] })
        ).toThrow(/table_id/);
    });

    it('takes permissions only for app keys', () => {
        expect(() =>
            parse_new_key({ name: 'x', access: 'read', permissions: [{ table_id: 3, read: true }] })
        ).toThrow(/app keys/);
    });
});

describe('allowed websites (#486)', () => {
    it('reads websites as origins', () => {
        expect(to_origin('https://Example.com')).toBe('https://example.com');
        expect(to_origin('https://example.com/')).toBe('https://example.com');
        expect(to_origin('example.com')).toBe('https://example.com');
        expect(to_origin('https://app.example.com:8443')).toBe('https://app.example.com:8443');
        expect(to_origin('http://localhost:5173')).toBe('http://localhost:5173');
        expect(to_origin('http://127.0.0.1:3000')).toBe('http://127.0.0.1:3000');
    });

    it('refuses what is not an origin', () => {
        for (const bad of [
            'http://example.com',
            'https://example.com/app',
            'https://example.com?x=1',
            'https://user:pw@example.com',
            'ftp://example.com',
            '',
            'https://',
            42
        ]) {
            expect(to_origin(bad)).toBeNull();
        }
    });

    it('parse_new_key takes up to MAX_KEY_ORIGINS websites, once each', () => {
        const key = parse_new_key({
            name: 'x',
            access: 'read',
            allowed_origins: ['https://a.example', 'a.example', 'http://localhost:3000']
        });
        expect(key.allowed_origins).toEqual(['https://a.example', 'http://localhost:3000']);
        expect(
            parse_new_key({ name: 'x', access: 'read', allowed_origins: [] }).allowed_origins
        ).toBe(null);
        const many = Array.from({ length: MAX_KEY_ORIGINS + 1 }, (_, i) => `https://s${i}.example`);
        expect(() => parse_new_key({ name: 'x', access: 'read', allowed_origins: many })).toThrow(
            BadRequestException
        );
        expect(() =>
            parse_new_key({ name: 'x', access: 'read', allowed_origins: ['http://a.example'] })
        ).toThrow(/Not a website/);
        expect(() =>
            parse_new_key({ name: 'x', access: 'read', allowed_origins: 'https://a.example' })
        ).toThrow(/list/);
    });

    it('a key without websites works from anywhere', () => {
        expect(origin_allowed(null, undefined)).toBe(true);
        expect(origin_allowed(undefined, 'https://other.example')).toBe(true);
        expect(origin_allowed([], 'https://other.example')).toBe(true);
    });

    it('a key with websites works from them only', () => {
        const allowed = ['https://guestbook.example', 'http://localhost:5173'];
        expect(origin_allowed(allowed, 'https://guestbook.example')).toBe(true);
        expect(origin_allowed(allowed, 'https://GUESTBOOK.example')).toBe(true);
        expect(origin_allowed(allowed, 'http://localhost:5173')).toBe(true);
    });

    it('refuses another origin, none at all, and a sandboxed page', () => {
        const allowed = ['https://guestbook.example'];
        expect(origin_allowed(allowed, 'https://evil.example')).toBe(false);
        expect(origin_allowed(allowed, 'https://guestbook.example.evil.example')).toBe(false);
        expect(origin_allowed(allowed, 'http://guestbook.example')).toBe(false);
        expect(origin_allowed(allowed, undefined)).toBe(false);
        expect(origin_allowed(allowed, '')).toBe(false);
        expect(origin_allowed(allowed, 'null')).toBe(false);
    });
});

describe('should_touch_last_used', () => {
    const now = new Date('2026-11-25T12:00:00Z');

    it('writes the first use and after a minute', () => {
        expect(should_touch_last_used(null, now)).toBe(true);
        expect(should_touch_last_used(new Date('2026-11-25T11:58:59Z'), now)).toBe(true);
    });

    it('skips the write within a minute', () => {
        expect(should_touch_last_used(new Date('2026-11-25T11:59:30Z'), now)).toBe(false);
    });
});

describe('revoked_cutoff', () => {
    it('is REVOKED_KEPT_DAYS before now', () => {
        const now = new Date('2026-11-25T12:00:00Z');
        expect(now.getTime() - revoked_cutoff(now).getTime()).toBe(
            REVOKED_KEPT_DAYS * 24 * 60 * 60 * 1000
        );
    });
});

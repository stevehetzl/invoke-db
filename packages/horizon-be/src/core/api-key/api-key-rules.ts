// Several API keys per account (#138): pure rules, unit-tested in api-key-rules.spec.ts.
// ApiKeyService stores the keys (Postgres `api_key`) and the bearer strategy resolves them.
import { createHash } from 'node:crypto';
import { BadRequestException, ForbiddenException } from '@nestjs/common';

// What a key, or a connected app's grant (#328), may do on its tables
export const API_KEY_ACCESS = ['read', 'read_write'] as const;
export type ApiKeyAccess = (typeof API_KEY_ACCESS)[number];
// Keys also come as `app` keys (#486), safe to put in a shared app's public code: each table has
// its own permissions (read rows, add rows, or both), and they never update or delete rows
export const KEY_ACCESS = [...API_KEY_ACCESS, 'app'] as const;
export type KeyAccess = (typeof KEY_ACCESS)[number];

/** What an app key may do on one table (#486): at least one of the two. */
export interface TablePermission {
    table_id: number;
    read: boolean;
    add: boolean;
}

// Live (not revoked) keys per account. #137 may set this per plan.
export const MAX_API_KEYS = 20;
export const MAX_KEY_NAME = 100;
export const MAX_KEY_TABLES = 100;
// The websites a key can be limited to (#486)
export const MAX_KEY_ORIGINS = 10;
export const MAX_ORIGIN_LENGTH = 200;
// The start of a key, kept in plain text so the owner can tell their keys apart
export const KEY_PREFIX_LENGTH = 6;
// last_used_datetime is written at most this often per key, not on every call
export const LAST_USED_EVERY_MS = 60 * 1000;
// A revoked key is listed this long, then deleted (#178). It never works again either way; this
// keeps the list short for an account that rotates keys often (the E2E test account revokes a
// few every run).
export const REVOKED_KEPT_DAYS = 7;

/** Keys revoked before this are deleted when the account's keys are listed. */
export function revoked_cutoff(now: Date): Date {
    return new Date(now.getTime() - REVOKED_KEPT_DAYS * 24 * 60 * 60 * 1000);
}

/** What one key may do; set on the `Account` an /api/v1 caller resolves to. */
export interface ApiKeyScope {
    // 0 for a connected app, which has `grant_id` instead
    key_id: number;
    // A connected app's grant (#328, OAuth on /mcp only); never set for an API key
    grant_id?: number;
    access: KeyAccess;
    // null: every table of the account, now and later. An app key's are its permissions' tables.
    table_ids: number[] | null;
    // An app key's permissions per table (#486); not set for other keys
    permissions?: TablePermission[] | null;
    // The websites the key works from (#486); null or not set: any
    allowed_origins?: string[] | null;
    // Who made a change, in the audit log (#217); never the key itself
    name?: string;
    prefix?: string;
    // null: no limit of its own, only the account's per-minute limit (#216)
    rate_limit: KeyRateLimit | null;
}

/**
 * A key's own request limit (#216), set when the key is made: on average `per_second` requests
 * a second, with up to `burst` at once (a token bucket of `burst` tokens refilled at `per_second`).
 */
export interface KeyRateLimit {
    per_second: number;
    burst: number;
}

export interface NewApiKey {
    name: string;
    access: KeyAccess;
    table_ids: number[] | null;
    // App keys only (#486)
    permissions: TablePermission[] | null;
    allowed_origins: string[] | null;
    rate_limit: KeyRateLimit | null;
}

export const MIN_KEY_RATE = 0.1;
export const MAX_KEY_RATE = 1000;
export const MAX_KEY_BURST = 10000;
// With no burst given, a key may make this many seconds' worth of requests at once
export const DEFAULT_BURST_SECONDS = 2;

/** The burst a key gets when none is given: two seconds' worth, at least one request. */
export function default_burst(per_second: number): number {
    return Math.min(MAX_KEY_BURST, Math.max(1, Math.ceil(per_second * DEFAULT_BURST_SECONDS)));
}

/** The key's limit from its stored columns, or null for a key without one. */
export function key_rate_limit(
    per_second: number | string | null | undefined,
    burst: number | string | null | undefined
): KeyRateLimit | null {
    if (per_second === null || per_second === undefined) return null;
    const rate = Number(per_second);
    if (!(rate > 0)) return null;
    const b = Number(burst);
    const has_burst = burst !== null && burst !== undefined && Number.isInteger(b) && b >= 1;
    return { per_second: rate, burst: has_burst ? b : default_burst(rate) };
}

/**
 * Keys are random 32-character strings (generate_api_key), so a fast hash is enough: there's
 * nothing to guess from it. Only this and the prefix are stored.
 */
export function hash_api_key(key: string): string {
    return createHash('sha256').update(key, 'utf8').digest('hex');
}

export function key_prefix(key: string): string {
    return key.slice(0, KEY_PREFIX_LENGTH);
}

function bad_request(message: string): never {
    throw new BadRequestException(message);
}

/**
 * Checks a create body: `{ name, access, table_ids?, permissions?, allowed_origins?,
 * rate_limit_per_second?, rate_limit_burst? }`. A read or read_write key takes `table_ids` (left
 * out or null: every table); an app key (#486) takes `permissions` instead,
 * `[{ table_id, read, add }]`, which are its tables.
 */
export function parse_new_key(body: unknown): NewApiKey {
    const b: any = body && typeof body === 'object' ? body : {};
    const name = typeof b.name === 'string' ? b.name.trim() : '';
    if (!name) bad_request('name is required');
    if (name.length > MAX_KEY_NAME) bad_request(`name is longer than ${MAX_KEY_NAME} characters`);
    if (!(KEY_ACCESS as readonly unknown[]).includes(b.access)) {
        bad_request(`access must be one of ${KEY_ACCESS.join(', ')}`);
    }
    let table_ids: number[] | null;
    let permissions: TablePermission[] | null = null;
    if (b.access === 'app') {
        if (b.table_ids !== undefined && b.table_ids !== null) {
            bad_request('An app key takes permissions, not table_ids');
        }
        permissions = parse_permissions(b.permissions);
        table_ids = permissions.map(p => p.table_id);
    } else {
        if (b.permissions !== undefined && b.permissions !== null) {
            bad_request('permissions are for app keys (access: app)');
        }
        table_ids = parse_table_ids(b.table_ids);
    }
    return {
        name,
        access: b.access,
        table_ids,
        permissions,
        allowed_origins: parse_origins(b.allowed_origins),
        rate_limit: parse_rate_limit(b)
    };
}

function parse_table_ids(value: unknown): number[] | null {
    if (value === undefined || value === null) return null;
    if (!Array.isArray(value)) bad_request('table_ids must be a list of table ids');
    const ids = value.map(Number);
    if (!ids.every(id => Number.isInteger(id) && id > 0)) {
        bad_request('table_ids must be a list of table ids');
    }
    const table_ids = [...new Set<number>(ids)];
    if (table_ids.length === 0) bad_request('Pick at least one table, or leave out table_ids');
    if (table_ids.length > MAX_KEY_TABLES) bad_request(`At most ${MAX_KEY_TABLES} tables`);
    return table_ids;
}

/**
 * An app key's `permissions` (#486): `[{ table_id, read, add }]`, each table once, each
 * allowed read, add or both.
 */
export function parse_permissions(value: unknown): TablePermission[] {
    if (!Array.isArray(value) || value.length === 0) {
        bad_request('An app key needs permissions: [{ table_id, read, add }]');
    }
    if (value.length > MAX_KEY_TABLES) bad_request(`At most ${MAX_KEY_TABLES} tables`);
    const out: TablePermission[] = [];
    for (const p of value) {
        if (!p || typeof p !== 'object' || Array.isArray(p)) {
            bad_request('Each permission is { table_id, read, add }');
        }
        const extra = Object.keys(p).filter(k => !['table_id', 'read', 'add'].includes(k));
        if (extra.length) bad_request(`Unknown permission key: ${extra.join(', ')}`);
        const table_id = Number(p.table_id);
        if (!Number.isInteger(table_id) || table_id <= 0) {
            bad_request('Each permission needs the table_id of a table');
        }
        for (const k of ['read', 'add']) {
            if (p[k] !== undefined && typeof p[k] !== 'boolean') {
                bad_request(`${k} must be true or false`);
            }
        }
        const read = p.read === true;
        const add = p.add === true;
        if (!read && !add) bad_request('Each table needs read, add or both');
        if (out.some(o => o.table_id === table_id)) {
            bad_request('Each table may be listed once in permissions');
        }
        out.push({ table_id, read, add });
    }
    return out;
}

const LOCAL_HOSTS = ['localhost', '127.0.0.1', '[::1]'];

/**
 * A website as an origin (`https://example.com`, `http://localhost:5173`): https, or http for
 * this computer only; no path, query or credentials. `example.com` alone means https. Null when
 * it isn't one.
 */
export function to_origin(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    let text = value.trim();
    if (!text || text.length > MAX_ORIGIN_LENGTH) return null;
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = `https://${text}`;
    let url: URL;
    try {
        url = new URL(text);
    } catch {
        return null;
    }
    if (url.username || url.password || url.search || url.hash) return null;
    if (url.pathname !== '/' && url.pathname !== '') return null;
    if (url.protocol === 'https:') return url.origin;
    if (url.protocol === 'http:' && LOCAL_HOSTS.includes(url.hostname)) return url.origin;
    return null;
}

/** `allowed_origins`: left out, null or empty for any website, else up to MAX_KEY_ORIGINS. */
export function parse_origins(value: unknown): string[] | null {
    if (value === undefined || value === null) return null;
    if (!Array.isArray(value)) bad_request('allowed_origins must be a list of websites');
    if (value.length === 0) return null;
    if (value.length > MAX_KEY_ORIGINS) bad_request(`At most ${MAX_KEY_ORIGINS} websites`);
    const origins: string[] = [];
    for (const v of value) {
        const origin = to_origin(v);
        if (!origin) {
            bad_request(
                `Not a website: ${JSON.stringify(v)}. Give its address, like https://example.com (http only for localhost)`
            );
        }
        if (!origins.includes(origin)) origins.push(origin);
    }
    return origins;
}

/**
 * Whether a request's `Origin` header is one of the key's websites (#486). A key without a list
 * works from anywhere; one with a list refuses a request without an `Origin` (a call from a
 * server or curl) or with `null` (a sandboxed page). This keeps casual copying out but isn't a
 * guarantee: anything but a browser can send any `Origin`.
 */
export function origin_allowed(allowed: string[] | null | undefined, origin: unknown): boolean {
    if (!allowed || allowed.length === 0) return true;
    if (typeof origin !== 'string' || !origin || origin === 'null') return false;
    const given = to_origin(origin);
    return !!given && allowed.includes(given);
}

export const ORIGIN_REFUSED_MESSAGE =
    "This API key doesn't work from this website. Add the website to the key's allowed websites, or make a new key.";

const is_blank = (v: unknown) => v === undefined || v === null || v === '';

/**
 * `rate_limit_per_second` (MIN_KEY_RATE..MAX_KEY_RATE, may be a fraction: 0.5 is 30 a minute)
 * and `rate_limit_burst` (a whole number from 1 to MAX_KEY_BURST; two seconds' worth when left
 * out). Both left out: no limit of the key's own, so only the account's limit applies.
 */
function parse_rate_limit(b: any): KeyRateLimit | null {
    if (is_blank(b.rate_limit_per_second)) {
        if (!is_blank(b.rate_limit_burst)) {
            bad_request('rate_limit_burst needs rate_limit_per_second');
        }
        return null;
    }
    const per_second = Number(b.rate_limit_per_second);
    if (
        typeof b.rate_limit_per_second === 'boolean' ||
        !Number.isFinite(per_second) ||
        per_second < MIN_KEY_RATE ||
        per_second > MAX_KEY_RATE
    ) {
        bad_request(
            `rate_limit_per_second must be a number from ${MIN_KEY_RATE} to ${MAX_KEY_RATE}`
        );
    }
    if (is_blank(b.rate_limit_burst)) return { per_second, burst: default_burst(per_second) };
    const burst = Number(b.rate_limit_burst);
    if (
        typeof b.rate_limit_burst === 'boolean' ||
        !Number.isInteger(burst) ||
        burst < 1 ||
        burst > MAX_KEY_BURST
    ) {
        bad_request(`rate_limit_burst must be a whole number from 1 to ${MAX_KEY_BURST}`);
    }
    return { per_second, burst };
}

/**
 * What a call does to a table: `read` its rows, `describe` it (its columns or OpenAPI spec: any
 * key that can use the table may), `add` rows, `change` them (update or delete), or manage the
 * table's `webhooks` (#494: list, add and delete them; read-write keys only). `false` is a read
 * and `true` a change, as callers before #486 passed it.
 */
export type KeyOperation = 'read' | 'describe' | 'add' | 'change' | 'webhooks';

export type KeyRefusal =
    'read_only' | 'table' | 'no_read' | 'no_add' | 'app_change' | 'app_webhooks';

/** Why a key can't make this call, or null if it can. */
export function key_refusal(
    scope: ApiKeyScope,
    table_id: number,
    op: KeyOperation | boolean = 'read'
): KeyRefusal | null {
    const want: KeyOperation = op === true ? 'change' : op === false ? 'read' : op;
    if (scope.access === 'app') {
        const p = (scope.permissions || []).find(x => x.table_id === Number(table_id));
        if (!p) return 'table';
        if (want === 'change') return 'app_change';
        if (want === 'webhooks') return 'app_webhooks';
        if (want === 'read' && !p.read) return 'no_read';
        if (want === 'add' && !p.add) return 'no_add';
        return null;
    }
    const writes = want === 'add' || want === 'change' || want === 'webhooks';
    if (writes && scope.access !== 'read_write') return 'read_only';
    if (scope.table_ids && !scope.table_ids.includes(Number(table_id))) return 'table';
    return null;
}

export const KEY_REFUSAL_MESSAGES: Record<KeyRefusal, string> = {
    read_only: 'This API key is read-only',
    table: "This API key can't access this table",
    no_read: 'This API key can add rows to this table but not read them',
    no_add: "This API key can't add rows to this table",
    app_change: "An app key can't update or delete rows",
    app_webhooks: "An app key can't manage webhooks"
};

/** Throws 403 unless the key may make this call. */
export function assert_key_allows(
    scope: ApiKeyScope | undefined,
    table_id: number,
    op: KeyOperation | boolean = 'read'
) {
    if (!scope) throw new ForbiddenException('Not an API key');
    const refusal = key_refusal(scope, table_id, op);
    if (refusal) throw new ForbiddenException(KEY_REFUSAL_MESSAGES[refusal]);
}

export function should_touch_last_used(last_used: Date | null | undefined, now: Date): boolean {
    if (!last_used) return true;
    return now.getTime() - new Date(last_used).getTime() >= LAST_USED_EVERY_MS;
}

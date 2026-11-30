// Sign-in for MCP connectors with OAuth 2.1 (#328): the pure rules, unit-tested in oauth.spec.ts.
// The MCP authorization spec asks for protected resource metadata (RFC 9728), authorization
// server metadata (RFC 8414), dynamic client registration (RFC 7591), the authorization code
// grant with PKCE (S256 only) and refresh tokens, with tokens bound to the /mcp resource
// (RFC 8707). OAuthService stores clients, grants and tokens in Postgres; codes live in memory
// (CodeStore below) for the few minutes between consent and exchange.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { API_KEY_ACCESS, ApiKeyAccess, MAX_KEY_TABLES } from '../api-key/api-key-rules';

// Owner's decisions (2026-11-30): access tokens 1 hour; refresh tokens 30 days, single-use and
// rotated (reusing one revokes the grant); a grant unused for 30 days needs a new sign-in.
export const ACCESS_TOKEN_SECONDS = 60 * 60;
export const REFRESH_TOKEN_DAYS = 30;
// Connected apps per account, apart from API keys (MAX_API_KEYS)
export const MAX_CONNECTED_APPS = 20;
// An authorization code is exchanged at once by the client; this is plenty
export const CODE_SECONDS = 5 * 60;
// Codes waiting in memory at once, all accounts; beyond it consent is refused until some expire
export const MAX_PENDING_CODES = 10000;
export const MAX_REDIRECT_URIS = 10;
export const MAX_REDIRECT_URI_LENGTH = 2000;
export const MAX_CLIENT_NAME = 100;
// A registered client nobody connected is deleted after this long
export const UNUSED_CLIENT_DAYS = 30;
// The grant's last use is written at most this often, not on every call
export const LAST_USED_EVERY_MS = 60 * 1000;

// Tokens start with these, so the bearer strategy knows an access token from an API key (32
// letters and digits, no underscore) or a login token (`internal_…`); the rest is hex.
export const ACCESS_TOKEN_PREFIX = 'ioa_';
export const REFRESH_TOKEN_PREFIX = 'ior_';
export const CLIENT_ID_PREFIX = 'ioc_';

export const MCP_PATH = '/mcp';
export const PROTECTED_RESOURCE_PATH = '/.well-known/oauth-protected-resource';
export const AUTHORIZATION_SERVER_PATH = '/.well-known/oauth-authorization-server';
// The app's consent page, under the app's path (APP_PATH in the frontend)
export const CONSENT_PAGE_PATH = '/db/connect';

const DAY_MS = 24 * 60 * 60 * 1000;

/** A random token with its prefix: 32 random bytes as hex. */
export function new_token(prefix: string): string {
    return prefix + randomBytes(32).toString('hex');
}

/** Tokens and codes are stored as their SHA-256 only. */
export function hash_token(token: string): string {
    return createHash('sha256').update(token, 'utf8').digest('hex');
}

export function is_access_token(token: unknown): token is string {
    return typeof token === 'string' && token.startsWith(ACCESS_TOKEN_PREFIX);
}

export function access_expiry(now: Date): Date {
    return new Date(now.getTime() + ACCESS_TOKEN_SECONDS * 1000);
}

export function refresh_expiry(now: Date): Date {
    return new Date(now.getTime() + REFRESH_TOKEN_DAYS * DAY_MS);
}

export function unused_client_cutoff(now: Date): Date {
    return new Date(now.getTime() - UNUSED_CLIENT_DAYS * DAY_MS);
}

export function should_touch_last_used(last_used: Date | null | undefined, now: Date): boolean {
    if (!last_used) return true;
    return now.getTime() - new Date(last_used).getTime() >= LAST_USED_EVERY_MS;
}

/** An OAuth error answer: `{ error, error_description }` with its HTTP status. */
export class OAuthError extends Error {
    constructor(
        readonly error: string,
        readonly description: string,
        readonly status = 400
    ) {
        super(description);
    }

    body() {
        return { error: this.error, error_description: this.description };
    }
}

// ---- URLs and metadata ----

/** The backend's public base URL, without a trailing slash. */
export function trim_base(base: string): string {
    let b = String(base || '');
    while (b.endsWith('/')) b = b.slice(0, -1);
    return b;
}

/** The protected resource tokens are bound to: the MCP endpoint's URL. */
export function mcp_resource(base: string): string {
    return trim_base(base) + MCP_PATH;
}

/** RFC 9728: where the MCP endpoint's authorization server is. */
export function protected_resource_metadata(base: string) {
    const b = trim_base(base);
    return {
        resource: mcp_resource(b),
        authorization_servers: [b],
        bearer_methods_supported: ['header'],
        scopes_supported: [...API_KEY_ACCESS],
        resource_name: 'InvokeDB'
    };
}

/** RFC 8414: the authorization server's endpoints and what it supports. */
export function authorization_server_metadata(base: string) {
    const b = trim_base(base);
    return {
        issuer: b,
        authorization_endpoint: `${b}/oauth/authorize`,
        token_endpoint: `${b}/oauth/token`,
        registration_endpoint: `${b}/oauth/register`,
        response_types_supported: ['code'],
        grant_types_supported: ['authorization_code', 'refresh_token'],
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['none'],
        scopes_supported: [...API_KEY_ACCESS]
    };
}

/** The `WWW-Authenticate` header of a 401 from /mcp: where to start signing in. */
export function www_authenticate(base: string, token_given: boolean): string {
    const url = trim_base(base) + PROTECTED_RESOURCE_PATH + MCP_PATH;
    const parts = [`Bearer resource_metadata="${url}"`];
    if (token_given) {
        parts.push('error="invalid_token"');
        parts.push('error_description="The access token is missing, expired or revoked"');
    }
    return parts.join(', ');
}

/** A resource URL compared loosely: scheme and host in lower case, no trailing slash. */
export function normalize_resource(value: string): string | null {
    let url: URL;
    try {
        url = new URL(value);
    } catch {
        return null;
    }
    if (url.hash || url.username || url.password) return null;
    let path = url.pathname;
    while (path.length > 1 && path.endsWith('/')) path = path.slice(0, -1);
    if (path === '/') path = '';
    return `${url.protocol}//${url.host}${path}${url.search}`.toLowerCase();
}

/**
 * Whether a request's `resource` names the MCP endpoint. Left out, it's the MCP endpoint (the
 * only resource there is); anything else, or more than one, is refused.
 */
export function resource_ok(given: unknown, expected: string): boolean {
    if (given === undefined || given === null || given === '') return true;
    if (typeof given !== 'string') return false;
    const g = normalize_resource(given);
    return g !== null && g === normalize_resource(expected);
}

// ---- Redirect URIs ----

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
// A desktop app's own scheme (RFC 8252 7.1), e.g. `cursor:` or `com.example.app:`; PKCE keeps
// another app that claims it from using the code. Never one a browser runs or reads itself.
const APP_SCHEME = /^[a-z][a-z0-9+.-]*:$/;
const BROWSER_SCHEMES = new Set([
    'javascript:',
    'data:',
    'file:',
    'blob:',
    'about:',
    'vbscript:',
    'filesystem:',
    'view-source:',
    'ftp:',
    'ws:',
    'wss:',
    'mailto:',
    'tel:',
    'sms:'
]);

function is_loopback_http(url: URL) {
    return url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname);
}

/**
 * Why a redirect URI can't be registered, or null if it can: https, http on a loopback address
 * (a desktop app), or a desktop app's own scheme like `cursor:`. Never a fragment or
 * credentials, never `javascript:` and the like.
 */
export function redirect_uri_problem(value: unknown): string | null {
    if (typeof value !== 'string' || value === '') return 'is not a URL';
    if (value.length > MAX_REDIRECT_URI_LENGTH) {
        return `is longer than ${MAX_REDIRECT_URI_LENGTH} characters`;
    }
    let url: URL;
    try {
        url = new URL(value);
    } catch {
        return 'is not a URL';
    }
    if (value.includes('#') || url.hash) return 'has a fragment';
    if (url.username || url.password) return 'has credentials';
    if (url.protocol === 'https:') return url.hostname ? null : 'has no host';
    if (is_loopback_http(url)) return null;
    if (url.protocol === 'http:') return 'must use https (http only on localhost)';
    if (APP_SCHEME.test(url.protocol) && !BROWSER_SCHEMES.has(url.protocol)) return null;
    return 'must use https';
}

/**
 * Whether `given` is one of a client's registered redirect URIs: exactly, except that on a
 * loopback address any port is allowed (RFC 8252 7.3: desktop apps pick a free port).
 */
export function redirect_uri_registered(registered: string[], given: unknown): boolean {
    if (typeof given !== 'string' || given === '') return false;
    if (registered.includes(given)) return true;
    let g: URL;
    try {
        g = new URL(given);
    } catch {
        return false;
    }
    if (!is_loopback_http(g)) return false;
    const without_port = (u: URL) => `${u.protocol}//${u.hostname}${u.pathname}${u.search}`;
    return registered.some(r => {
        try {
            const u = new URL(r);
            return is_loopback_http(u) && without_port(u) === without_port(g);
        } catch {
            return false;
        }
    });
}

/** The redirect URI with these query parameters added (empty values left out). */
export function redirect_with(uri: string, params: Record<string, string | undefined>): string {
    const url = new URL(uri);
    for (const [k, v] of Object.entries(params)) {
        if (typeof v === 'string' && v !== '') url.searchParams.set(k, v);
    }
    return url.toString();
}

// ---- Dynamic client registration ----

export interface NewClient {
    name: string;
    redirect_uris: string[];
}

/** Takes out control characters and extra spaces from a client's name. */
export function clean_client_name(value: unknown): string {
    if (typeof value !== 'string') return '';
    return value
        .replace(/[\u0000-\u001f\u007f]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

/** Checks a registration request (RFC 7591). Throws an OAuthError the client can read. */
export function parse_registration(body: unknown): NewClient {
    const b: any = body && typeof body === 'object' ? body : {};
    const uris = b.redirect_uris;
    if (!Array.isArray(uris) || uris.length === 0) {
        throw new OAuthError('invalid_redirect_uri', 'redirect_uris is required');
    }
    if (uris.length > MAX_REDIRECT_URIS) {
        throw new OAuthError('invalid_redirect_uri', `At most ${MAX_REDIRECT_URIS} redirect_uris`);
    }
    for (const uri of uris) {
        const problem = redirect_uri_problem(uri);
        if (problem) {
            throw new OAuthError('invalid_redirect_uri', `redirect_uri ${problem}`);
        }
    }
    const list = (v: unknown) => (Array.isArray(v) ? v : v === undefined ? null : []);
    const grant_types = list(b.grant_types);
    if (grant_types && !grant_types.includes('authorization_code')) {
        throw new OAuthError(
            'invalid_client_metadata',
            'grant_types must include authorization_code'
        );
    }
    const response_types = list(b.response_types);
    if (response_types && !response_types.includes('code')) {
        throw new OAuthError('invalid_client_metadata', 'response_types must include code');
    }
    let name = clean_client_name(b.client_name);
    if (name.length > MAX_CLIENT_NAME) name = name.slice(0, MAX_CLIENT_NAME).trim();
    return { name: name || 'Unnamed app', redirect_uris: [...new Set<string>(uris)] };
}

/** The registration answer: a public client, so no secret. */
export function registration_answer(client: {
    client_id: string;
    name: string;
    redirect_uris: string[];
    created_datetime: Date;
}) {
    return {
        client_id: client.client_id,
        client_id_issued_at: Math.floor(new Date(client.created_datetime).getTime() / 1000),
        client_name: client.name,
        redirect_uris: client.redirect_uris,
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none'
    };
}

// ---- Authorization request ----

export interface RegisteredClient {
    client_id: string;
    name: string;
    redirect_uris: string[];
}

export interface AuthorizeRequest {
    client_id: string;
    client_name: string;
    redirect_uri: string;
    state: string | undefined;
    code_challenge: string;
}

/**
 * The outcome of checking an authorization request: `ok`; `show`, an error for the person in
 * the browser (unknown client or redirect URI: never redirect there); or `redirect`, an error
 * sent back to the client's redirect URI.
 */
export type AuthorizeCheck =
    { ok: AuthorizeRequest } | { show: string } | { redirect: string; error: string };

const one = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

// RFC 7636: 43 to 128 unreserved characters; an S256 challenge is 43 base64url characters
const VERIFIER = /^[A-Za-z0-9\-._~]{43,128}$/;
const S256_CHALLENGE = /^[A-Za-z0-9\-_]{43}$/;

export function check_authorize(
    query: unknown,
    client: RegisteredClient | null,
    resource: string
): AuthorizeCheck {
    const q: any = query && typeof query === 'object' ? query : {};
    if (!one(q.client_id) || !client || client.client_id !== q.client_id) {
        return { show: 'This app is not registered with InvokeDB. Try connecting it again.' };
    }
    let redirect_uri = one(q.redirect_uri);
    if (q.redirect_uri === undefined && client.redirect_uris.length === 1) {
        redirect_uri = client.redirect_uris[0];
    }
    if (!redirect_uri || !redirect_uri_registered(client.redirect_uris, redirect_uri)) {
        return { show: "The app's redirect address doesn't match its registration." };
    }
    const state = one(q.state);
    const fail = (error: string, description: string): AuthorizeCheck => ({
        redirect: redirect_with(redirect_uri, { error, error_description: description, state }),
        error: description
    });
    if (q.response_type !== 'code') {
        return fail('unsupported_response_type', 'response_type must be code');
    }
    if (q.code_challenge_method !== 'S256') {
        return fail('invalid_request', 'PKCE with code_challenge_method S256 is required');
    }
    const challenge = one(q.code_challenge);
    if (!challenge || !S256_CHALLENGE.test(challenge)) {
        return fail('invalid_request', 'code_challenge is missing or malformed');
    }
    if (!resource_ok(q.resource, resource)) {
        return fail('invalid_target', 'This server only grants access to its MCP endpoint');
    }
    return {
        ok: {
            client_id: client.client_id,
            client_name: client.name,
            redirect_uri,
            state,
            code_challenge: challenge
        }
    };
}

// ---- Consent ----

export interface ConsentScope {
    access: ApiKeyAccess;
    // null: every table of the account, now and later
    table_ids: number[] | null;
}

/** What the person approved: `{ access, table_ids? }`, like an API key (parse_new_key). */
export function parse_consent_scope(body: unknown): ConsentScope {
    const b: any = body && typeof body === 'object' ? body : {};
    if (!(API_KEY_ACCESS as readonly unknown[]).includes(b.access)) {
        throw new OAuthError(
            'invalid_request',
            `access must be one of ${API_KEY_ACCESS.join(', ')}`
        );
    }
    let table_ids: number[] | null = null;
    if (b.table_ids !== undefined && b.table_ids !== null) {
        const bad = () =>
            new OAuthError('invalid_request', 'table_ids must be a list of table ids');
        if (!Array.isArray(b.table_ids)) throw bad();
        const ids = b.table_ids.map(Number);
        if (!ids.every(id => Number.isInteger(id) && id > 0)) throw bad();
        table_ids = [...new Set<number>(ids)];
        if (table_ids.length === 0) {
            throw new OAuthError('invalid_request', 'Pick at least one table, or all of them');
        }
        if (table_ids.length > MAX_KEY_TABLES) {
            throw new OAuthError('invalid_request', `At most ${MAX_KEY_TABLES} tables`);
        }
    }
    return { access: b.access, table_ids };
}

// ---- PKCE ----

/** The S256 challenge of a verifier: base64url(SHA-256(verifier)), no padding. */
export function pkce_challenge(verifier: string): string {
    return createHash('sha256').update(verifier, 'ascii').digest('base64url');
}

/** Whether a verifier is well-formed and matches the challenge (compared in constant time). */
export function pkce_matches(verifier: unknown, challenge: string): boolean {
    if (typeof verifier !== 'string' || !VERIFIER.test(verifier)) return false;
    const a = Buffer.from(pkce_challenge(verifier));
    const b = Buffer.from(String(challenge));
    return a.length === b.length && timingSafeEqual(a, b);
}

// ---- Codes ----

export interface CodeGrant extends AuthorizeRequest, ConsentScope {
    account_id: number;
}

interface PendingCode {
    grant: CodeGrant;
    expires_at: number;
    // Set by the first token request with the code
    taken: boolean;
    // The grant that request made, revoked if the code comes again
    grant_id?: number;
}

export type CodeTake =
    { ok: CodeGrant; use: (grant_id: number) => void } | { reused: number | null } | null;

/**
 * Authorization codes, between consent and the token request, in memory (one API process,
 * like the two-factor login challenge). Only their hashes are kept. A code works once; one
 * that comes again within its lifetime revokes the grant it made (RFC 6749 4.1.2).
 */
export class CodeStore {
    private readonly codes = new Map<string, PendingCode>();

    constructor(private readonly now: () => number = Date.now) {}

    get size() {
        return this.codes.size;
    }

    /** A new code for this grant, or null when too many are waiting. */
    issue(grant: CodeGrant): string | null {
        this.sweep();
        if (this.codes.size >= MAX_PENDING_CODES) return null;
        const code = randomBytes(32).toString('hex');
        this.codes.set(hash_token(code), {
            grant,
            expires_at: this.now() + CODE_SECONDS * 1000,
            taken: false
        });
        return code;
    }

    /**
     * The code's grant, with `use` to call once the grant is made; `{ reused }` (the grant id it
     * made, or null) for a code used before; null for an unknown or expired one.
     */
    take(code: unknown): CodeTake {
        if (typeof code !== 'string' || code === '') return null;
        this.sweep();
        const key = hash_token(code);
        const entry = this.codes.get(key);
        if (!entry) return null;
        if (entry.taken) return { reused: entry.grant_id ?? null };
        entry.taken = true;
        return {
            ok: entry.grant,
            use: (grant_id: number) => {
                entry.grant_id = grant_id;
            }
        };
    }

    private sweep() {
        const now = this.now();
        for (const [key, entry] of this.codes) {
            if (entry.expires_at <= now) this.codes.delete(key);
        }
    }
}

// ---- Token requests ----

/** The token answer (RFC 6749 5.1). */
export function token_answer(access_token: string, refresh_token: string, access: ApiKeyAccess) {
    return {
        access_token,
        token_type: 'Bearer',
        expires_in: ACCESS_TOKEN_SECONDS,
        refresh_token,
        scope: access
    };
}

/** A form field that must be one string (a repeated field is refused). */
export function field(body: unknown, name: string): string | undefined {
    const b: any = body && typeof body === 'object' ? body : {};
    const v = b[name];
    if (v === undefined || v === null || v === '') return undefined;
    if (typeof v !== 'string') {
        throw new OAuthError('invalid_request', `${name} must be given once`);
    }
    return v;
}

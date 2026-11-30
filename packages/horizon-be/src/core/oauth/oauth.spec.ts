import { createHash } from 'node:crypto';
import {
    ACCESS_TOKEN_PREFIX,
    ACCESS_TOKEN_SECONDS,
    CODE_SECONDS,
    CodeStore,
    CodeGrant,
    OAuthError,
    REFRESH_TOKEN_PREFIX,
    access_expiry,
    authorization_server_metadata,
    check_authorize,
    clean_client_name,
    field,
    hash_token,
    is_access_token,
    mcp_resource,
    new_token,
    parse_consent_scope,
    parse_registration,
    pkce_challenge,
    pkce_matches,
    protected_resource_metadata,
    redirect_uri_problem,
    redirect_uri_registered,
    redirect_with,
    refresh_expiry,
    resource_ok,
    token_answer,
    www_authenticate
} from './oauth';

const BASE = 'https://api.invokedb.com';
// RFC 7636 appendix B
const VERIFIER = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
const CHALLENGE = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';

const oauth_error = (fn: () => unknown): OAuthError => {
    try {
        fn();
    } catch (ex) {
        expect(ex).toBeInstanceOf(OAuthError);
        return ex as OAuthError;
    }
    throw new Error('did not throw');
};

describe('PKCE', () => {
    it('computes the S256 challenge of RFC 7636', () => {
        expect(pkce_challenge(VERIFIER)).toBe(CHALLENGE);
    });

    it('accepts only the matching, well-formed verifier', () => {
        expect(pkce_matches(VERIFIER, CHALLENGE)).toBe(true);
        expect(pkce_matches(VERIFIER.slice(0, -1) + 'F', CHALLENGE)).toBe(false);
        expect(pkce_matches(undefined, CHALLENGE)).toBe(false);
        expect(pkce_matches('', CHALLENGE)).toBe(false);
        // Too short (42) and a character outside the unreserved set
        expect(pkce_matches('a'.repeat(42), pkce_challenge('a'.repeat(42)))).toBe(false);
        expect(pkce_matches('a'.repeat(42) + '!', pkce_challenge('a'.repeat(42) + '!'))).toBe(
            false
        );
        expect(pkce_matches('a'.repeat(129), pkce_challenge('a'.repeat(129)))).toBe(false);
        // The challenge itself isn't a verifier for itself (plain is not supported)
        expect(pkce_matches(CHALLENGE, CHALLENGE)).toBe(false);
    });
});

describe('tokens', () => {
    it('are prefixed random hex, stored as SHA-256', () => {
        const a = new_token(ACCESS_TOKEN_PREFIX);
        const b = new_token(ACCESS_TOKEN_PREFIX);
        expect(a).toMatch(/^ioa_[0-9a-f]{64}$/);
        expect(a).not.toBe(b);
        expect(hash_token(a)).toBe(createHash('sha256').update(a).digest('hex'));
        expect(new_token(REFRESH_TOKEN_PREFIX)).toMatch(/^ior_/);
    });

    it('tells an access token from an API key, a login token and a refresh token', () => {
        expect(is_access_token(new_token(ACCESS_TOKEN_PREFIX))).toBe(true);
        expect(is_access_token('fmh99QgCYnufhYDuAYSgpPblGAYgEWi7')).toBe(false);
        expect(is_access_token('internal_abc')).toBe(false);
        expect(is_access_token(new_token(REFRESH_TOKEN_PREFIX))).toBe(false);
        expect(is_access_token(undefined)).toBe(false);
    });

    it('last an hour (access) and 30 days (refresh)', () => {
        const now = new Date('2026-11-30T12:00:00Z');
        expect(access_expiry(now).toISOString()).toBe('2026-11-30T13:00:00.000Z');
        expect(refresh_expiry(now).toISOString()).toBe('2026-12-30T12:00:00.000Z');
        expect(token_answer('a', 'r', 'read')).toEqual({
            access_token: 'a',
            token_type: 'Bearer',
            expires_in: ACCESS_TOKEN_SECONDS,
            refresh_token: 'r',
            scope: 'read'
        });
    });
});

describe('metadata', () => {
    it('points the MCP resource at this server', () => {
        expect(mcp_resource(`${BASE}/`)).toBe(`${BASE}/mcp`);
        expect(protected_resource_metadata(BASE)).toMatchObject({
            resource: `${BASE}/mcp`,
            authorization_servers: [BASE]
        });
        expect(authorization_server_metadata(`${BASE}/`)).toMatchObject({
            issuer: BASE,
            authorization_endpoint: `${BASE}/oauth/authorize`,
            token_endpoint: `${BASE}/oauth/token`,
            registration_endpoint: `${BASE}/oauth/register`,
            code_challenge_methods_supported: ['S256'],
            token_endpoint_auth_methods_supported: ['none']
        });
    });

    it('answers a 401 with where to sign in', () => {
        const url = `${BASE}/.well-known/oauth-protected-resource/mcp`;
        expect(www_authenticate(BASE, false)).toBe(`Bearer resource_metadata="${url}"`);
        expect(www_authenticate(BASE, true)).toContain('error="invalid_token"');
    });
});

describe('resource (RFC 8707)', () => {
    const mcp = `${BASE}/mcp`;

    it('is the MCP endpoint when left out', () => {
        expect(resource_ok(undefined, mcp)).toBe(true);
        expect(resource_ok('', mcp)).toBe(true);
    });

    it('matches the MCP endpoint loosely, and nothing else', () => {
        expect(resource_ok(mcp, mcp)).toBe(true);
        expect(resource_ok(`${mcp}/`, mcp)).toBe(true);
        expect(resource_ok('HTTPS://API.invokedb.com/mcp', mcp)).toBe(true);
        expect(resource_ok(`${BASE}/api/v1`, mcp)).toBe(false);
        expect(resource_ok(BASE, mcp)).toBe(false);
        expect(resource_ok('https://evil.example/mcp', mcp)).toBe(false);
        expect(resource_ok(`${mcp}#x`, mcp)).toBe(false);
        expect(resource_ok([mcp, mcp], mcp)).toBe(false);
        expect(resource_ok('not a url', mcp)).toBe(false);
    });
});

describe('redirect URIs', () => {
    it('allows https, loopback http and private-use schemes', () => {
        expect(redirect_uri_problem('https://claude.ai/api/mcp/auth_callback')).toBeNull();
        expect(redirect_uri_problem('http://localhost:6274/oauth/callback')).toBeNull();
        expect(redirect_uri_problem('http://127.0.0.1:33418/')).toBeNull();
        expect(redirect_uri_problem('http://[::1]:8080/cb')).toBeNull();
        expect(redirect_uri_problem('com.example.app:/oauth')).toBeNull();
        expect(redirect_uri_problem('cursor://anysphere.cursor-retrieval/oauth')).toBeNull();
    });

    it('refuses anything else', () => {
        for (const uri of [
            'http://claude.ai/callback',
            'javascript:alert(1)',
            'data:text/html,hi',
            'file:///etc/passwd',
            'JavaScript:alert(1)',
            'blob:https://claude.ai/x',
            'https://claude.ai/cb#frag',
            'https://user:pw@claude.ai/cb',
            '/relative',
            '',
            42,
            `https://claude.ai/${'a'.repeat(2000)}`
        ]) {
            expect([uri, redirect_uri_problem(uri)]).not.toEqual([uri, null]);
        }
    });

    it('match exactly, except for the port on a loopback address', () => {
        const registered = ['https://claude.ai/api/mcp/auth_callback', 'http://127.0.0.1/cb'];
        expect(redirect_uri_registered(registered, registered[0])).toBe(true);
        expect(
            redirect_uri_registered(registered, 'https://claude.ai/api/mcp/auth_callback/')
        ).toBe(false);
        expect(redirect_uri_registered(registered, 'https://claude.ai/api/mcp/other')).toBe(false);
        expect(
            redirect_uri_registered(registered, 'https://claude.ai:444/api/mcp/auth_callback')
        ).toBe(false);
        expect(redirect_uri_registered(registered, 'http://127.0.0.1:5173/cb')).toBe(true);
        expect(redirect_uri_registered(registered, 'http://127.0.0.1:5173/other')).toBe(false);
        expect(redirect_uri_registered(registered, 'http://localhost:5173/cb')).toBe(false);
        expect(redirect_uri_registered(registered, undefined)).toBe(false);
    });

    it('carry the answer in the query', () => {
        expect(redirect_with('https://a.example/cb?x=1', { code: 'c', state: 's&t', no: '' })).toBe(
            'https://a.example/cb?x=1&code=c&state=s%26t'
        );
    });
});

describe('client registration', () => {
    it('takes the redirect URIs and a cleaned-up name', () => {
        expect(
            parse_registration({
                client_name: '  Claude\n\u0007 ',
                redirect_uris: ['https://claude.ai/cb', 'https://claude.ai/cb'],
                grant_types: ['authorization_code', 'refresh_token'],
                response_types: ['code'],
                token_endpoint_auth_method: 'none'
            })
        ).toEqual({ name: 'Claude', redirect_uris: ['https://claude.ai/cb'] });
        expect(parse_registration({ redirect_uris: ['https://a.example/cb'] }).name).toBe(
            'Unnamed app'
        );
        expect(
            parse_registration({ client_name: 'x'.repeat(300), redirect_uris: ['https://a.b/c'] })
                .name
        ).toHaveLength(100);
        expect(clean_client_name(42)).toBe('');
    });

    it('refuses bad redirect URIs and grant types', () => {
        expect(oauth_error(() => parse_registration({})).error).toBe('invalid_redirect_uri');
        expect(oauth_error(() => parse_registration({ redirect_uris: [] })).error).toBe(
            'invalid_redirect_uri'
        );
        expect(
            oauth_error(() => parse_registration({ redirect_uris: ['http://evil.example/cb'] }))
                .error
        ).toBe('invalid_redirect_uri');
        const many = Array.from({ length: 11 }, (_, i) => `https://a.example/${i}`);
        expect(oauth_error(() => parse_registration({ redirect_uris: many })).error).toBe(
            'invalid_redirect_uri'
        );
        expect(
            oauth_error(() =>
                parse_registration({
                    redirect_uris: ['https://a.example/cb'],
                    grant_types: ['client_credentials']
                })
            ).error
        ).toBe('invalid_client_metadata');
        expect(
            oauth_error(() =>
                parse_registration({
                    redirect_uris: ['https://a.example/cb'],
                    response_types: ['token']
                })
            ).error
        ).toBe('invalid_client_metadata');
    });
});

describe('authorization requests', () => {
    const client = {
        client_id: 'ioc_1',
        name: 'Claude',
        redirect_uris: ['https://claude.ai/cb']
    };
    const query = {
        response_type: 'code',
        client_id: 'ioc_1',
        redirect_uri: 'https://claude.ai/cb',
        code_challenge: CHALLENGE,
        code_challenge_method: 'S256',
        state: 'xyz',
        resource: `${BASE}/mcp`
    };
    const mcp = `${BASE}/mcp`;

    it('accepts a good request', () => {
        expect(check_authorize(query, client, mcp)).toEqual({
            ok: {
                client_id: 'ioc_1',
                client_name: 'Claude',
                redirect_uri: 'https://claude.ai/cb',
                state: 'xyz',
                code_challenge: CHALLENGE
            }
        });
        // One registered redirect URI may be left out
        const { redirect_uri: _, ...without } = query;
        expect(check_authorize(without, client, mcp)).toHaveProperty('ok');
    });

    it('never redirects for an unknown client or redirect URI', () => {
        expect(check_authorize(query, null, mcp)).toHaveProperty('show');
        expect(check_authorize({ ...query, client_id: 'ioc_2' }, client, mcp)).toHaveProperty(
            'show'
        );
        expect(
            check_authorize({ ...query, redirect_uri: 'https://evil.example/cb' }, client, mcp)
        ).toHaveProperty('show');
        const two = { ...client, redirect_uris: ['https://a.example/1', 'https://a.example/2'] };
        const { redirect_uri: _, ...without } = query;
        expect(check_authorize(without, two, mcp)).toHaveProperty('show');
    });

    it('sends other errors back to the client, with its state', () => {
        const error_of = (q: any) => {
            const r = check_authorize(q, client, mcp) as any;
            expect(r.redirect).toMatch(/^https:\/\/claude\.ai\/cb\?/);
            const url = new URL(r.redirect);
            expect(url.searchParams.get('state')).toBe('xyz');
            return url.searchParams.get('error');
        };
        expect(error_of({ ...query, response_type: 'token' })).toBe('unsupported_response_type');
        expect(error_of({ ...query, code_challenge_method: 'plain' })).toBe('invalid_request');
        expect(error_of({ ...query, code_challenge_method: undefined })).toBe('invalid_request');
        expect(error_of({ ...query, code_challenge: 'short' })).toBe('invalid_request');
        expect(error_of({ ...query, resource: `${BASE}/api/v1` })).toBe('invalid_target');
    });
});

describe('consent scope', () => {
    it('is read or read/write, for every table or some', () => {
        expect(parse_consent_scope({ access: 'read' })).toEqual({
            access: 'read',
            table_ids: null
        });
        expect(parse_consent_scope({ access: 'read_write', table_ids: [3, '3', 4] })).toEqual({
            access: 'read_write',
            table_ids: [3, 4]
        });
    });

    it('refuses anything else', () => {
        for (const body of [
            {},
            { access: 'admin' },
            { access: 'read', table_ids: [] },
            { access: 'read', table_ids: 'all' },
            { access: 'read', table_ids: [0] },
            { access: 'read', table_ids: Array.from({ length: 101 }, (_, i) => i + 1) }
        ]) {
            expect(oauth_error(() => parse_consent_scope(body)).error).toBe('invalid_request');
        }
    });
});

describe('codes', () => {
    const grant: CodeGrant = {
        client_id: 'ioc_1',
        client_name: 'Claude',
        redirect_uri: 'https://claude.ai/cb',
        state: undefined,
        code_challenge: CHALLENGE,
        access: 'read',
        table_ids: null,
        account_id: 7
    };

    it('work once; a second use names the grant to revoke', () => {
        const store = new CodeStore();
        const code = store.issue(grant)!;
        expect(code).toMatch(/^[0-9a-f]{64}$/);
        const first = store.take(code) as any;
        expect(first.ok).toEqual(grant);
        expect(store.take(code)).toEqual({ reused: null });
        first.use(12);
        expect(store.take(code)).toEqual({ reused: 12 });
        expect(store.take('nope')).toBeNull();
        expect(store.take(undefined)).toBeNull();
    });

    it('expire', () => {
        let now = 0;
        const store = new CodeStore(() => now);
        const code = store.issue(grant)!;
        now = CODE_SECONDS * 1000;
        expect(store.take(code)).toBeNull();
        expect(store.size).toBe(0);
    });
});

describe('token request fields', () => {
    it('are single strings', () => {
        expect(field({ code: 'a' }, 'code')).toBe('a');
        expect(field({ code: '' }, 'code')).toBeUndefined();
        expect(field(undefined, 'code')).toBeUndefined();
        expect(oauth_error(() => field({ code: ['a', 'b'] }, 'code')).error).toBe(
            'invalid_request'
        );
    });
});

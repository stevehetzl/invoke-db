import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, IsNull, LessThan, MoreThan, Repository } from 'typeorm';
import { Account } from '@app/core/account/account.entity';
import { FileDirectory } from '@app/core/file-directory/file-directory.entity';
import { OAuthClient, OAuthGrant, OAuthToken } from '@app/core/oauth/oauth.entity';
import {
    ACCESS_TOKEN_PREFIX,
    AuthorizeCheck,
    CLIENT_ID_PREFIX,
    CodeStore,
    MAX_CONNECTED_APPS,
    OAuthError,
    REFRESH_TOKEN_PREFIX,
    access_expiry,
    check_authorize,
    field,
    hash_token,
    is_access_token,
    mcp_resource,
    new_token,
    parse_consent_scope,
    parse_registration,
    pkce_matches,
    redirect_with,
    refresh_expiry,
    registration_answer,
    resource_ok,
    should_touch_last_used,
    token_answer,
    unused_client_cutoff
} from '@app/core/oauth/oauth';
import { assert_verified, is_verified } from '@app/core/email-verification/email-verification';
import { is_demo_account } from '@app/core/demo/demo';
import { oauth_app_change } from '@app/core/audit/audit';
import { AuditService } from '../audit/audit.service';

const INVALID_GRANT = 'The code or refresh token is invalid, expired or already used';

// MCP connectors that sign in with OAuth (#328): client registration, the consent page's
// requests, the token endpoint, the bearer strategy's token lookup and the Account page's list
// of connected apps. A grant acts like an API key with the same scope rules, on /mcp only.
@Injectable()
export class OAuthService {
    private readonly codes = new CodeStore();

    constructor(
        @InjectRepository(OAuthClient)
        private readonly client_repository: Repository<OAuthClient>,
        @InjectRepository(OAuthGrant)
        private readonly grant_repository: Repository<OAuthGrant>,
        @InjectRepository(OAuthToken)
        private readonly token_repository: Repository<OAuthToken>,
        @InjectRepository(Account)
        private readonly account_repository: Repository<Account>,
        @InjectRepository(FileDirectory)
        private readonly file_directory_repository: Repository<FileDirectory>,
        private readonly data_source: DataSource,
        private readonly audit_svc: AuditService
    ) {}

    // ---- Registration (public) ----

    /** RFC 7591: a new public client. Clients nobody approved for a while are dropped first. */
    async register(body: unknown) {
        const input = parse_registration(body);
        await this.client_repository.delete({
            last_used_datetime: IsNull(),
            created_datetime: LessThan(unused_client_cutoff(new Date()))
        });
        const saved = await this.client_repository.save(
            this.client_repository.create({
                client_id: new_token(CLIENT_ID_PREFIX),
                name: input.name,
                redirect_uris: input.redirect_uris
            })
        );
        return registration_answer(saved);
    }

    private async client(client_id: unknown): Promise<OAuthClient | null> {
        if (typeof client_id !== 'string' || !client_id.startsWith(CLIENT_ID_PREFIX)) return null;
        return await this.client_repository.findOneBy({ client_id });
    }

    /** Checks an authorization request's parameters (the query the client sent). */
    async check(query: any, base: string): Promise<AuthorizeCheck> {
        const client = await this.client(query && query.client_id);
        return check_authorize(query, client, mcp_resource(base));
    }

    // ---- The consent page (session only) ----

    /**
     * What the consent page shows: the app, where it sends the person back, the account's
     * tables and how many apps are connected. `{ redirect, redirect_host, error }` for an error
     * the client must get: the page shows it with a link the person clicks, never sending them
     * on by itself, since anyone can register a client (no open redirect, RFC 9700 4.11.2).
     * 400 for one only the person can see.
     */
    async consent_info(account_id: number, query: any, base: string) {
        const checked = await this.check(query, base);
        if ('show' in checked) throw new BadRequestException(checked.show);
        if ('redirect' in checked) {
            return {
                redirect: checked.redirect,
                redirect_host: redirect_host(checked.redirect),
                error: checked.error
            };
        }
        const { client_name, redirect_uri } = checked.ok;
        await this.prune(account_id);
        const tables = await this.tables_by_id(account_id);
        return {
            client_name,
            redirect_host: redirect_host(redirect_uri),
            tables: [...tables].map(([id, name]) => ({ id, name })),
            connected: await this.grant_repository.countBy({ account_id }),
            max: MAX_CONNECTED_APPS
        };
    }

    /**
     * The person's answer: `{ ...the authorization request, approve, access, table_ids? }`.
     * Answers `{ redirect }`: the client's redirect URI with a code (approved) or
     * `error=access_denied`.
     */
    async consent(account_id: number, body: any, base: string) {
        const b = body && typeof body === 'object' ? body : {};
        const checked = await this.check(b, base);
        if ('show' in checked) throw new BadRequestException(checked.show);
        if ('redirect' in checked) return { redirect: checked.redirect };
        const request = checked.ok;
        if (b.approve !== true) {
            return {
                redirect: redirect_with(request.redirect_uri, {
                    error: 'access_denied',
                    error_description: 'The person declined',
                    state: request.state
                })
            };
        }
        // Like an API key: a verified email (#132)
        const account = await this.account_repository.findOneBy({ id: account_id });
        assert_verified(account);
        let scope;
        try {
            scope = parse_consent_scope(b);
        } catch (ex) {
            if (ex instanceof OAuthError) throw new BadRequestException(ex.description);
            throw ex;
        }
        if (scope.table_ids) {
            const tables = await this.tables_by_id(account_id);
            if (!scope.table_ids.every(id => tables.has(id))) {
                throw new BadRequestException('table_ids: not a table of this account');
            }
        }
        await this.assert_room(account_id);
        const code = this.codes.issue({ ...request, ...scope, account_id });
        if (!code) throw new BadRequestException('Too many sign-ins at once. Try again shortly.');
        await this.client_repository.update(
            { client_id: request.client_id },
            { last_used_datetime: new Date() }
        );
        return { redirect: redirect_with(request.redirect_uri, { code, state: request.state }) };
    }

    private async assert_room(account_id: number) {
        await this.prune(account_id);
        const live = await this.grant_repository.countBy({ account_id });
        if (live >= MAX_CONNECTED_APPS) {
            throw new BadRequestException(
                `An account can have ${MAX_CONNECTED_APPS} connected apps. Revoke one on the Account page to connect another.`
            );
        }
    }

    // ---- The token endpoint (public) ----

    /** RFC 6749 3.2: an authorization code or a refresh token for new tokens. */
    async token(body: unknown, base: string) {
        const grant_type = field(body, 'grant_type');
        if (!resource_ok(field(body, 'resource'), mcp_resource(base))) {
            throw new OAuthError('invalid_target', 'This server only issues tokens for /mcp');
        }
        if (grant_type === 'authorization_code') return await this.exchange_code(body);
        if (grant_type === 'refresh_token') return await this.refresh(body);
        throw new OAuthError(
            'unsupported_grant_type',
            'grant_type must be authorization_code or refresh_token'
        );
    }

    private async exchange_code(body: unknown) {
        const client_id = field(body, 'client_id');
        const taken = this.codes.take(field(body, 'code'));
        if (!taken) throw new OAuthError('invalid_grant', INVALID_GRANT);
        if ('reused' in taken) {
            // A code used twice: whoever has it may not be the app, so the grant it made goes
            if (taken.reused) await this.delete_grant(taken.reused);
            throw new OAuthError('invalid_grant', INVALID_GRANT);
        }
        const request = taken.ok;
        if (!client_id || client_id !== request.client_id) {
            throw new OAuthError('invalid_grant', 'The code was issued to another client');
        }
        const redirect_uri = field(body, 'redirect_uri');
        if (redirect_uri !== undefined && redirect_uri !== request.redirect_uri) {
            throw new OAuthError('invalid_grant', 'redirect_uri differs from the authorization');
        }
        if (!pkce_matches(field(body, 'code_verifier'), request.code_challenge)) {
            throw new OAuthError('invalid_grant', 'code_verifier does not match the challenge');
        }
        const account = await this.account_repository.findOneBy({
            id: request.account_id,
            deleted: false
        });
        if (!account || !is_verified(account) || is_demo_account(account)) {
            throw new OAuthError('invalid_grant', INVALID_GRANT);
        }
        await this.prune(account.id);
        if (
            (await this.grant_repository.countBy({ account_id: account.id })) >= MAX_CONNECTED_APPS
        ) {
            throw new OAuthError('invalid_grant', 'This account has too many connected apps');
        }

        const now = new Date();
        const grant = await this.grant_repository.save(
            this.grant_repository.create({
                account_id: account.id,
                client_id: request.client_id,
                client_name: request.client_name,
                access: request.access,
                table_ids: request.table_ids,
                expires_at: refresh_expiry(now)
            })
        );
        taken.use(grant.id);
        await this.audit_svc
            .record(account, null, [
                { action: 'oauth_app.connected', ...oauth_app_change('oauth_app.connected', grant) }
            ])
            .catch(err => console.error('oauth: could not record the connection', err));
        return await this.issue(grant, now);
    }

    private async refresh(body: unknown) {
        const client_id = field(body, 'client_id');
        const presented = field(body, 'refresh_token');
        if (!presented || !presented.startsWith(REFRESH_TOKEN_PREFIX)) {
            throw new OAuthError('invalid_grant', INVALID_GRANT);
        }
        const token = await this.token_repository.findOneBy({
            token_hash: hash_token(presented),
            kind: 'refresh'
        });
        if (!token) throw new OAuthError('invalid_grant', INVALID_GRANT);
        const grant = await this.grant_repository.findOneBy({ id: token.grant_id });
        const now = new Date();
        if (!grant || grant.expires_at <= now || token.expires_at <= now) {
            throw new OAuthError('invalid_grant', INVALID_GRANT);
        }
        if (!client_id || client_id !== grant.client_id) {
            throw new OAuthError('invalid_grant', 'The refresh token was issued to another client');
        }
        // Single use: only the first request to mark it used goes on. A second use means the
        // token leaked (or a race with a copy of it), so the grant is revoked.
        const marked = await this.token_repository.update(
            { id: token.id, used_at: IsNull() },
            { used_at: now }
        );
        if (!marked.affected) {
            await this.delete_grant(grant.id);
            throw new OAuthError('invalid_grant', INVALID_GRANT);
        }
        const account = await this.account_repository.findOneBy({
            id: grant.account_id,
            deleted: false
        });
        if (!account || !is_verified(account) || is_demo_account(account)) {
            throw new OAuthError('invalid_grant', INVALID_GRANT);
        }
        await this.grant_repository.update({ id: grant.id }, { expires_at: refresh_expiry(now) });
        // Tokens that ran out are of no more use, not even to catch a reuse
        await this.token_repository.delete({ grant_id: grant.id, expires_at: LessThan(now) });
        return await this.issue(grant, now);
    }

    // A new access token and refresh token for the grant
    private async issue(grant: OAuthGrant, now: Date) {
        const access_token = new_token(ACCESS_TOKEN_PREFIX);
        const refresh_token = new_token(REFRESH_TOKEN_PREFIX);
        await this.token_repository.save([
            this.token_repository.create({
                grant_id: grant.id,
                account_id: grant.account_id,
                kind: 'access',
                token_hash: hash_token(access_token),
                expires_at: access_expiry(now)
            }),
            this.token_repository.create({
                grant_id: grant.id,
                account_id: grant.account_id,
                kind: 'refresh',
                token_hash: hash_token(refresh_token),
                expires_at: refresh_expiry(now)
            })
        ]);
        return token_answer(access_token, refresh_token, grant.access);
    }

    // ---- The bearer strategy (/mcp only) ----

    /**
     * The account a live access token belongs to, with its grant's scope on it (`key_scope`,
     * with `grant_id`), or null for an unknown, expired or revoked token, or a deleted account.
     */
    async account_from_access_token(token: unknown): Promise<Account | null> {
        if (!is_access_token(token)) return null;
        const now = new Date();
        const row = await this.token_repository.findOneBy({
            token_hash: hash_token(token),
            kind: 'access',
            expires_at: MoreThan(now)
        });
        if (!row) return null;
        const grant = await this.grant_repository.findOneBy({
            id: row.grant_id,
            expires_at: MoreThan(now)
        });
        if (!grant) return null;
        const account = await this.account_repository.findOneBy({
            id: grant.account_id,
            deleted: false
        });
        if (!account) return null;

        if (should_touch_last_used(grant.last_used_datetime, now)) {
            this.grant_repository
                .update({ id: grant.id }, { last_used_datetime: now })
                .catch(err => console.error('oauth: could not record last use', err));
        }
        account.key_scope = {
            key_id: 0,
            grant_id: grant.id,
            access: grant.access,
            table_ids: grant.table_ids,
            name: grant.client_name,
            rate_limit: null
        };
        return account;
    }

    // ---- The Account page (session only) ----

    /** `{ apps, max }`: the account's connected apps, newest first. Never a token. */
    async list(account_id: number) {
        await this.prune(account_id);
        const grants = await this.grant_repository.find({
            where: { account_id },
            order: { id: 'DESC' }
        });
        const tables = await this.tables_by_id(account_id);
        return {
            apps: grants.map(g => ({
                id: g.id,
                name: g.client_name,
                access: g.access,
                table_ids: g.table_ids,
                tables: g.table_ids
                    ? g.table_ids
                          .filter(id => tables.has(id))
                          .map(id => ({ id, name: tables.get(id) }))
                    : null,
                created_datetime: g.created_datetime,
                last_used_datetime: g.last_used_datetime,
                expires_at: g.expires_at
            })),
            max: MAX_CONNECTED_APPS
        };
    }

    /** Revokes one of the account's connected apps: its tokens stop working at once. */
    async revoke(account_id: number, id: unknown) {
        const grant_id = Number(id);
        if (!account_id || !Number.isInteger(grant_id) || grant_id <= 0) {
            throw new NotFoundException();
        }
        const grant = await this.grant_repository.findOneBy({ id: grant_id, account_id });
        if (!grant) throw new NotFoundException();
        await this.delete_grant(grant.id);
        const account = await this.account_repository.findOneBy({ id: account_id });
        await this.audit_svc
            .record(account, null, [
                { action: 'oauth_app.revoked', ...oauth_app_change('oauth_app.revoked', grant) }
            ])
            .catch(err => console.error('oauth: could not record the revoke', err));
        return { revoked: true };
    }

    // A grant and its tokens, in one transaction
    private async delete_grant(grant_id: number) {
        await this.data_source.transaction(async m => {
            await m.delete(OAuthToken, { grant_id });
            await m.delete(OAuthGrant, { id: grant_id });
        });
    }

    // Grants whose refresh token ran out need a new sign-in: they're gone, with their tokens
    // (ON DELETE CASCADE), and no longer count against MAX_CONNECTED_APPS
    private async prune(account_id: number) {
        await this.grant_repository.delete({ account_id, expires_at: LessThan(new Date()) });
    }

    // The account's tables (not folders), by id
    private async tables_by_id(account_id: number): Promise<Map<number, string>> {
        const rows = await this.file_directory_repository.findBy({
            account_id,
            type: 'file',
            deleted: false
        });
        return new Map(rows.map(r => [r.id, r.name]));
    }
}

/** The host the app sends the person back to, shown on the consent page. */
function redirect_host(uri: string): string {
    try {
        const url = new URL(uri);
        return url.host || url.protocol;
    } catch {
        return '';
    }
}

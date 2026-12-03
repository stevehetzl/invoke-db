import { ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { origin_allowed, ORIGIN_REFUSED_MESSAGE } from '@app/core/api-key/api-key-rules';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Strategy } from 'passport-http-bearer';
import { PassportStrategy } from '@nestjs/passport';
import { Session } from '@app/core/session/session.entity';
import { ApiKeyService } from '../api-key/api-key.service';
import { OAuthService } from '../oauth/oauth.service';
import { Account } from '@app/core/account/account.entity';
import { session_usable } from '@app/core/session/session-rules';
import { is_verified } from '@app/core/email-verification/email-verification';
import { is_demo_account } from '@app/core/demo/demo';
import { is_access_token, MCP_PATH } from '@app/core/oauth/oauth';

/** Whether a request is for the MCP endpoint, the only place a connected app's token works. */
export function is_mcp_request(req: any): boolean {
    const path = typeof req?.path === 'string' ? req.path : '';
    return path === MCP_PATH || path === `${MCP_PATH}/`;
}

@Injectable()
export class HttpStrategy extends PassportStrategy(Strategy) {
    constructor(
        @InjectRepository(Session)
        private readonly session_repository: Repository<Session>,
        @InjectRepository(Account)
        private readonly account_repository: Repository<Account>,
        private readonly api_key_service: ApiKeyService,
        private readonly oauth_service: OAuthService
    ) {
        super({ passReqToCallback: true });
    }

    // A login token gives its Session; an API key gives its Account, with the key's scope on it
    // (`key_scope`, #138); a connected app's access token (#328) gives its Account with the
    // grant's scope, on /mcp only (the resource it was issued for)
    async validate(req: any, key_or_token: string) {
        if (key_or_token) {
            if (key_or_token.indexOf('internal_') > -1) {
                const session = await this.session_repository.findOneBy({ token: key_or_token });
                // A deleted account's sessions are refused (#282), and an expired demo's (#333)
                const account =
                    session &&
                    (await this.account_repository.findOne({
                        select: { id: true, deleted: true, demo_expires_at: true },
                        where: { id: session.account_id }
                    }));
                if (session_usable(session, account)) {
                    return session;
                }
            } else if (is_access_token(key_or_token)) {
                if (is_mcp_request(req)) {
                    const account =
                        await this.oauth_service.account_from_access_token(key_or_token);
                    if (account && is_verified(account) && !is_demo_account(account)) {
                        return account;
                    }
                }
            } else {
                const account = await this.api_key_service.account_from_key(key_or_token);
                // An API key works once the account's email is verified (#132), and never for
                // a demo account (#333; it can't make one either)
                if (account && is_verified(account) && !is_demo_account(account)) {
                    // A key limited to some websites (#486) is refused from any other
                    if (!origin_allowed(account.key_scope?.allowed_origins, req?.headers?.origin)) {
                        throw new ForbiddenException(ORIGIN_REFUSED_MESSAGE);
                    }
                    return account;
                }
            }
        }

        throw new UnauthorizedException();
    }
}

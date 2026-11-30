import {
    Body,
    Controller,
    Delete,
    Get,
    HttpStatus,
    Param,
    Post,
    Query,
    Request,
    Res,
    UseGuards
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import env from '@app/env';
import { OAuthService } from '@app/application/oauth/oauth.service';
import {
    CONSENT_PAGE_PATH,
    OAuthError,
    authorization_server_metadata,
    protected_resource_metadata
} from '@app/core/oauth/oauth';
import { public_backend_url } from '@app/web/http/public-api-url';
import { session_account_id } from '@app/web/http/_auth/request-account';
import { NoDemoGuard } from '@app/web/http/_auth/demo.guard';
import { RateLimiter } from '@app/web/http/_rate-limit/rate-limit';

const HOUR_MS = 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;

// Anyone may register a client or ask for tokens, so both are limited per IP (in memory, one
// API process, like the email routes' limits)
const register_limit = new RateLimiter(30, HOUR_MS);
const token_limit = new RateLimiter(120, MINUTE_MS);

const too_many = new OAuthError('slow_down', 'Too many requests. Wait a while and try again.', 429);

// An OAuth answer: JSON that's never cached (RFC 6749 5.1), errors as `{ error,
// error_description }` rather than the app's `{ status, message }`
async function answer(res: any, status: number, run: () => Promise<any>) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Pragma', 'no-cache');
    try {
        const body = await run();
        res.status(status).json(body);
    } catch (ex) {
        if (!(ex instanceof OAuthError)) throw ex;
        res.status(ex.status).json(ex.body());
    }
}

// Discovery (#328): RFC 9728 protected resource metadata for /mcp (at the root and with the
// resource's path) and RFC 8414 authorization server metadata. Public.
@Controller('.well-known')
export class OAuthMetadataController {
    @Get('oauth-protected-resource')
    resource(@Request() req) {
        return protected_resource_metadata(public_backend_url(req));
    }

    @Get('oauth-protected-resource/mcp')
    mcp_resource(@Request() req) {
        return protected_resource_metadata(public_backend_url(req));
    }

    @Get('oauth-authorization-server')
    server(@Request() req) {
        return authorization_server_metadata(public_backend_url(req));
    }
}

// The authorization server (#328) for MCP connectors such as claude.ai's and ChatGPT's. Sign-in
// and approval happen on the app's consent page (CONSENT_PAGE_PATH) with the person's own
// session (and two-factor, as usual).
@Controller('oauth')
export class OAuthController {
    constructor(private readonly oauth_service: OAuthService) {}

    /** RFC 7591 dynamic client registration: `{ redirect_uris, client_name? }`. Public. */
    @Post('register')
    async register(@Body() body, @Request() req, @Res() res) {
        await answer(res, HttpStatus.CREATED, async () => {
            if (!register_limit.hit(`ip:${req.ip ?? 'unknown'}`)) throw too_many;
            return await this.oauth_service.register(body);
        });
    }

    /**
     * The authorization endpoint: sends the browser to the app's consent page with the same
     * query, where the person signs in (if they aren't) and approves or declines.
     */
    @Get('authorize')
    authorize(@Request() req, @Res() res) {
        const url = String(req.originalUrl || req.url || '');
        const q = url.indexOf('?');
        const query = q >= 0 ? url.slice(q) : '';
        const base = String(env.HORIZON_FE_PUB_HTTP_URL || '').replace(/\/+$/, '');
        res.redirect(HttpStatus.FOUND, `${base}${CONSENT_PAGE_PATH}${query}`);
    }

    /**
     * The token endpoint: `grant_type=authorization_code` (`code`, `code_verifier`,
     * `client_id`, `redirect_uri`, `resource`) or `refresh_token` (`refresh_token`,
     * `client_id`), as a form or JSON. Public clients: no secret, PKCE instead.
     */
    @Post('token')
    async token(@Body() body, @Request() req, @Res() res) {
        await answer(res, HttpStatus.OK, async () => {
            if (!token_limit.hit(`ip:${req.ip ?? 'unknown'}`)) throw too_many;
            return await this.oauth_service.token(body, public_backend_url(req));
        });
    }

    /** The consent page's details for an authorization request (its query, as sent). */
    @Get('consent')
    @UseGuards(AuthGuard('bearer'))
    async consent_info(@Query() query, @Request() req) {
        return await this.oauth_service.consent_info(
            session_account_id(req.user),
            query,
            public_backend_url(req)
        );
    }

    /**
     * The person's answer: the authorization request's parameters plus `approve` (true or
     * false), `access` ('read' or 'read_write') and `table_ids` (left out: every table).
     * Answers `{ redirect }`, where the page sends the browser. Not in the no-signup demo.
     */
    @Post('consent')
    @UseGuards(AuthGuard('bearer'), NoDemoGuard)
    async consent(@Body() body, @Request() req) {
        return await this.oauth_service.consent(
            session_account_id(req.user),
            body,
            public_backend_url(req)
        );
    }
}

// The Account page's connected apps (#328), for the signed-in app only
@Controller('connected-app')
@UseGuards(AuthGuard('bearer'), NoDemoGuard)
export class ConnectedAppController {
    constructor(private readonly oauth_service: OAuthService) {}

    /** `{ apps, max }`: never a token. */
    @Get()
    async list(@Request() req) {
        return await this.oauth_service.list(session_account_id(req.user));
    }

    /** Revokes the app: its tokens stop working at once. */
    @Delete(':id')
    async revoke(@Param('id') id: string, @Request() req) {
        return await this.oauth_service.revoke(session_account_id(req.user), id);
    }
}

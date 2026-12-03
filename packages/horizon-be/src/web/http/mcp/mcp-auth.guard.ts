import {
    ExecutionContext,
    ForbiddenException,
    Injectable,
    UnauthorizedException
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { www_authenticate } from '@app/core/oauth/oauth';
import { public_backend_url } from '@app/web/http/public-api-url';

// The bearer check on /mcp (#305, #328): an API key or a connected app's access token. A 401
// carries `WWW-Authenticate` pointing at the protected resource metadata, which is how an MCP
// client (claude.ai's connector, ChatGPT's) finds where to sign in; with `invalid_token` when a
// token was sent, so the client refreshes it or signs in again.
@Injectable()
export class McpAuthGuard extends AuthGuard('bearer') {
    handleRequest(err: any, user: any, _info: any, context: ExecutionContext) {
        if (!err && user) return user;
        // A good key refused for its website (#486): signing in again wouldn't help
        if (err instanceof ForbiddenException) throw err;
        const http = context.switchToHttp();
        const req = http.getRequest();
        const res = http.getResponse();
        const header = String(req?.headers?.authorization || '');
        const token_given = /^bearer\s+\S/i.test(header);
        res.setHeader('WWW-Authenticate', www_authenticate(public_backend_url(req), token_given));
        throw new UnauthorizedException();
    }
}

import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { HttpStrategy } from './http.strategy';

// Stand-ins: the real ones pull in TypeORM and ESM-only packages
jest.mock('../api-key/api-key.service', () => ({ ApiKeyService: class {} }));
jest.mock('../oauth/oauth.service', () => ({ OAuthService: class {} }));

// An API key limited to some websites (#486) is refused from any other `Origin`, with a 403
// that says why rather than the 401 of an unknown key.

function strategy(allowed_origins: string[] | null) {
    const account: any = {
        id: 1,
        email_verified: true,
        key_scope: { key_id: 5, access: 'app', table_ids: [3], allowed_origins, rate_limit: null }
    };
    const api_key_service = { account_from_key: jest.fn(async () => account) };
    const s = new HttpStrategy({} as any, {} as any, api_key_service as any, {} as any);
    const call = (origin?: string) =>
        s.validate({ path: '/api/v1/query', headers: origin ? { origin } : {} }, 'K'.repeat(32));
    return { call, account };
}

describe('HttpStrategy: allowed websites (#486)', () => {
    it('lets a listed website use the key', async () => {
        const { call, account } = strategy(['https://guestbook.example']);
        await expect(call('https://guestbook.example')).resolves.toBe(account);
    });

    it('refuses another website, and a call with no Origin', async () => {
        const { call } = strategy(['https://guestbook.example']);
        await expect(call('https://copycat.example')).rejects.toThrow(ForbiddenException);
        await expect(call('https://copycat.example')).rejects.toThrow(
            /doesn't work from this website/
        );
        await expect(call()).rejects.toThrow(ForbiddenException);
    });

    it('a key without websites works from anywhere', async () => {
        const { call, account } = strategy(null);
        await expect(call('https://anywhere.example')).resolves.toBe(account);
        await expect(call()).resolves.toBe(account);
    });

    it('an unknown key is still a 401', async () => {
        const s = new HttpStrategy(
            {} as any,
            {} as any,
            { account_from_key: async () => null } as any,
            {} as any
        );
        await expect(s.validate({ path: '/api/v1/query', headers: {} }, 'nope')).rejects.toThrow(
            UnauthorizedException
        );
    });
});

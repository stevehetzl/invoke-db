import { LiveChangeService } from './live-change.service';
import { WebsocketClientStore } from '@app/websocket/client.store';
import { run_with_tab } from '@app/core/live/request-tab';
import _c from '@app/constants';

jest.mock('@app/logger', () => ({ __esModule: true, default: { error: jest.fn() } }));

describe('LiveChangeService (#458)', () => {
    function with_clients(ids: string[]) {
        const store = new WebsocketClientStore();
        const sent: any[] = [];
        const client = {
            send_to_client_account: jest.fn(m => sent.push(m))
        };
        jest.spyOn(store, 'get_client').mockImplementation(id =>
            ids.includes(id) ? (client as any) : undefined
        );
        return { svc: new LiveChangeService(store), sent, client };
    }

    const account = { id: 7, email: 'a@b.c' };

    it("sends to the account's browsers, quietly, with the tab of the request", async () => {
        const { svc, sent } = with_clients([_c.HORIZON_BE_WS_CLIENT_ID]);
        await run_with_tab('tab12345', async () => {
            await Promise.resolve();
            svc.rows(account, 3, 'created', ['a']);
        });
        expect(sent).toEqual([
            {
                recipientId: _c.HORIZON_FE_WS_CLIENT_ID,
                accountId: 7,
                quiet: true,
                payload: expect.objectContaining({
                    event: 'ROWS_CHANGED',
                    file_id: 3,
                    ids: ['a'],
                    actor: { type: 'user', label: 'a@b.c' },
                    tab: 'tab12345'
                })
            }
        ]);
    });

    it('names an API key or a connected app as History does, and no tab outside a request', () => {
        const { svc, sent } = with_clients([_c.HORIZON_PRC_WS_CLIENT_ID]);
        const by_key = { id: 7, key_scope: { key_id: 2, name: 'Agent', prefix: 'abc123' } };
        const by_app = { id: 7, key_scope: { grant_id: 4, name: 'Claude' } };
        svc.columns(by_key, 3);
        svc.tables(by_app, 'created', [9]);
        expect(sent.map(m => m.payload)).toEqual([
            {
                event: 'COLUMNS_CHANGED',
                file_id: 3,
                actor: { type: 'api_key', label: 'Agent (abc123…)' },
                tab: null
            },
            {
                event: 'TABLES_CHANGED',
                kind: 'created',
                ids: [9],
                actor: { type: 'app', label: 'Claude (connected app)' },
                tab: null
            }
        ]);
    });

    it('never throws: no websocket client, a failing one, or no account', () => {
        const none = with_clients([]);
        expect(() => none.svc.rows(account, 3, 'updated', ['a'])).not.toThrow();
        expect(none.sent).toHaveLength(0);

        const failing = with_clients([_c.HORIZON_BE_WS_CLIENT_ID]);
        failing.client.send_to_client_account.mockImplementation(() => {
            throw new Error('socket closed');
        });
        expect(() => failing.svc.tables(account, 'deleted', [1])).not.toThrow();

        const ok = with_clients([_c.HORIZON_BE_WS_CLIENT_ID]);
        ok.svc.rows(null, 3, 'updated', ['a']);
        ok.svc.rows(account, 3, 'updated', []);
        expect(ok.sent).toHaveLength(0);
    });
});

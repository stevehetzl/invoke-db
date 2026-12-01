import { Injectable } from '@nestjs/common';
import { WebsocketClientStore } from '@app/websocket/client.store';
import { AuditActor, actor_of } from '@app/core/audit/audit';
import {
    LiveChange,
    RowChangeKind,
    TableChangeKind,
    columns_changed,
    rows_changed,
    tables_changed
} from '@app/core/live/live-change';
import { current_tab } from '@app/core/live/request-tab';
import _c from '@app/constants';
import logger from '@app/logger';

// The roles' websocket clients a message can leave from, in order: whichever this process has
const SENDERS = [
    _c.HORIZON_BE_WS_CLIENT_ID,
    _c.HORIZON_PRC_WS_CLIENT_ID,
    _c.HORIZON_FS_WS_CLIENT_ID
];

// Live changes (#458): tells the account's open browsers that its tables, rows or columns
// changed, whoever changed them, so the tables pane and an open grid show it without a reload.
// Called after the change is written, next to the webhook and audit hooks; a change that
// fails sends nothing. Sending is fire and forget: never awaited, never throws, and quiet
// when no browser of the account is open.
@Injectable()
export class LiveChangeService {
    constructor(private readonly ws_store: WebsocketClientStore) {}

    /** Rows of table `file_id` created, updated or deleted by `account` (an actor of History). */
    rows(account: any, file_id: number | string, kind: RowChangeKind, ids: unknown[]) {
        this.safely(account, actor => rows_changed(file_id, kind, ids, actor, current_tab()));
    }

    /** Columns of table `file_id` added, changed or deleted. */
    columns(account: any, file_id: number | string) {
        this.safely(account, actor => columns_changed(file_id, actor, current_tab()));
    }

    /** Tables or folders created, renamed, moved or deleted. `actor`: when not the account's. */
    tables(account: any, kind: TableChangeKind, ids: unknown[], actor?: AuditActor) {
        this.safely(account, a => tables_changed(kind, ids, a, current_tab()), actor);
    }

    private safely(
        account: any,
        build: (actor: AuditActor) => LiveChange | null,
        actor?: AuditActor
    ) {
        try {
            const account_id = account && Number(account.id);
            if (!account_id) return;
            const message = build(actor || actor_of(account));
            if (!message) return;
            const from = SENDERS.find(id => this.ws_store.get_client(id));
            // No websocket client in this process (a test, or still starting): nobody to tell
            if (!from) return;
            this.ws_store.send_direct_message_account(
                from,
                _c.HORIZON_FE_WS_CLIENT_ID,
                account_id,
                message,
                true
            );
        } catch (ex) {
            logger.error(`Live change not sent: ${ex && ex.message}`);
        }
    }
}

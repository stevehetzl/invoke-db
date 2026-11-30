import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn } from 'typeorm';
import type { ApiKeyAccess } from '../api-key/api-key-rules';

// MCP connectors that sign in with OAuth (#328, core/oauth/oauth.ts).

// An app registered itself (dynamic client registration): a public client, so no secret. Not
// any account's: it's only tied to one through a grant.
@Entity('oauth_client')
export class OAuthClient {
    @PrimaryGeneratedColumn()
    id: number;

    @Column({ type: 'varchar', unique: true })
    client_id: string;

    @Column({ type: 'varchar' })
    name: string;

    @Column({ type: 'text', array: true })
    redirect_uris: string[];

    @CreateDateColumn({ type: 'timestamptz' })
    created_datetime: Date;

    // The last time someone approved it; a client never approved is deleted after
    // UNUSED_CLIENT_DAYS
    @Column({ type: 'timestamptz', nullable: true })
    last_used_datetime: Date | null;
}

// A connected app: what a person approved for a client on the consent page. It acts like an API
// key with the same scope rules, but only on /mcp. Revoking deletes it and its tokens.
@Entity('oauth_grant')
export class OAuthGrant {
    @PrimaryGeneratedColumn()
    id: number;

    @Column()
    account_id: number;

    @Column({ type: 'varchar' })
    client_id: string;

    // The client's name when it was approved, shown on the Account page and in the history
    @Column({ type: 'varchar' })
    client_name: string;

    @Column({ type: 'varchar' })
    access: ApiKeyAccess;

    // null: every table of the account
    @Column({ type: 'int', array: true, nullable: true })
    table_ids: number[] | null;

    @CreateDateColumn({ type: 'timestamptz' })
    created_datetime: Date;

    @Column({ type: 'timestamptz', nullable: true })
    last_used_datetime: Date | null;

    // When its refresh token runs out (REFRESH_TOKEN_DAYS after the last refresh); after it the
    // app must sign in again, and the grant is deleted
    @Column({ type: 'timestamptz' })
    expires_at: Date;
}

// A grant's access and refresh tokens, by their SHA-256. A refresh token is used once
// (`used_at`); kept until it expires so a second use can be caught.
@Entity('oauth_token')
export class OAuthToken {
    @PrimaryGeneratedColumn()
    id: number;

    @Column()
    grant_id: number;

    @Column()
    account_id: number;

    @Column({ type: 'varchar' })
    kind: 'access' | 'refresh';

    @Column({ type: 'varchar', unique: true })
    token_hash: string;

    @Column({ type: 'timestamptz' })
    expires_at: Date;

    @Column({ type: 'timestamptz', nullable: true })
    used_at: Date | null;
}

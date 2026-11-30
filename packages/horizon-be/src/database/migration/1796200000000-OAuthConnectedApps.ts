import { MigrationInterface, QueryRunner } from 'typeorm';

// MCP connectors that sign in with OAuth (#328): registered clients, the grants people approve
// (connected apps) and their tokens, stored as SHA-256 hashes. Grants and tokens go with their
// account (AccountDeletionService's ACCOUNT_TABLES) and tokens with their grant.
export class OAuthConnectedApps1796200000000 implements MigrationInterface {
    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`
            CREATE TABLE IF NOT EXISTS oauth_client (
                id SERIAL PRIMARY KEY,
                client_id VARCHAR NOT NULL UNIQUE,
                name VARCHAR NOT NULL,
                redirect_uris TEXT[] NOT NULL,
                created_datetime TIMESTAMPTZ NOT NULL DEFAULT now(),
                last_used_datetime TIMESTAMPTZ NULL
            )
        `);
        await queryRunner.query(`
            CREATE TABLE IF NOT EXISTS oauth_grant (
                id SERIAL PRIMARY KEY,
                account_id INT NOT NULL REFERENCES account(id) ON DELETE CASCADE,
                client_id VARCHAR NOT NULL,
                client_name VARCHAR NOT NULL,
                access VARCHAR NOT NULL,
                table_ids INT[] NULL,
                created_datetime TIMESTAMPTZ NOT NULL DEFAULT now(),
                last_used_datetime TIMESTAMPTZ NULL,
                expires_at TIMESTAMPTZ NOT NULL
            )
        `);
        await queryRunner.query(
            `CREATE INDEX IF NOT EXISTS oauth_grant_account_id_idx ON oauth_grant (account_id)`
        );
        await queryRunner.query(`
            CREATE TABLE IF NOT EXISTS oauth_token (
                id SERIAL PRIMARY KEY,
                grant_id INT NOT NULL REFERENCES oauth_grant(id) ON DELETE CASCADE,
                account_id INT NOT NULL REFERENCES account(id) ON DELETE CASCADE,
                kind VARCHAR NOT NULL,
                token_hash VARCHAR NOT NULL UNIQUE,
                expires_at TIMESTAMPTZ NOT NULL,
                used_at TIMESTAMPTZ NULL
            )
        `);
        await queryRunner.query(
            `CREATE INDEX IF NOT EXISTS oauth_token_grant_id_idx ON oauth_token (grant_id)`
        );
        await queryRunner.query(
            `CREATE INDEX IF NOT EXISTS oauth_token_account_id_idx ON oauth_token (account_id)`
        );
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`DROP TABLE IF EXISTS oauth_token`);
        await queryRunner.query(`DROP TABLE IF EXISTS oauth_grant`);
        await queryRunner.query(`DROP TABLE IF EXISTS oauth_client`);
    }
}

import { MigrationInterface, QueryRunner } from 'typeorm';

// Keys a shared app can carry in public (#486): an `app` key has its own permissions per table
// (read, add rows, or both; never update or delete), kept in `permissions`, and any key may list
// the websites (origins) it works from. Existing keys get neither, so they work as before.
export class AppKeys1796300000000 implements MigrationInterface {
    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE api_key ADD COLUMN permissions JSONB`);
        await queryRunner.query(`ALTER TABLE api_key ADD COLUMN allowed_origins TEXT[]`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        // Without its permissions an app key would read as a read key for its tables, which
        // would let anyone read an add-only table: app keys go
        await queryRunner.query(`DELETE FROM api_key WHERE access = 'app'`);
        await queryRunner.query(`ALTER TABLE api_key DROP COLUMN allowed_origins`);
        await queryRunner.query(`ALTER TABLE api_key DROP COLUMN permissions`);
    }
}

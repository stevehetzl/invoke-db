import {
    Controller,
    Get,
    Request,
    Post,
    HttpStatus,
    HttpException,
    HttpCode,
    Put,
    Delete,
    Param,
    UseGuards,
    UseInterceptors
} from '@nestjs/common';
import { WebFileService } from '@app/application/web-file/web-file.service';
import { WebhookService } from '@app/application/webhook/webhook.service';
import { AccountService } from '@app/application/account/account.service';
import { FileDirectoryService } from '@app/application/file-directory/file-directory.service';
import { AuthGuard } from '@nestjs/passport';
import { api_key_account } from '@app/web/http/_auth/request-account';
import { assert_key_allows, KeyOperation } from '@app/core/api-key/api-key-rules';
import { public_api_base_url } from '@app/web/http/public-api-url';
import { table_named } from '@app/core/file-directory/table-lookup';
import { OnboardingInterceptor } from './onboarding.interceptor';
import { ApiKeyUsageGuard } from './api-key-usage.guard';

@Controller('api/v1')
// The key's own rate limit and its request log (#216), once the key is known
@UseGuards(AuthGuard('bearer'), ApiKeyUsageGuard)
// A successful call ticks the onboarding checklist's last step (#143)
@UseInterceptors(OnboardingInterceptor)
export class ExternalV1Controller {
    constructor(
        private readonly web_file_service: WebFileService,
        private readonly account_service: AccountService,
        private readonly file_dir_service: FileDirectoryService,
        private readonly webhook_service: WebhookService
    ) {}

    // The table's id, once the key may make this call on it (#138): a read-only key can't add or
    // change rows; a key limited to some tables only reaches those; an app key (#486) has its
    // own permissions per table (read, add) and never changes rows.
    async get_file_id(user, file_name, op: KeyOperation = 'read') {
        const account = api_key_account(user);
        if (typeof file_name !== 'string' || file_name.length === 0) {
            throw new HttpException(
                `The 'table' query parameter is required`,
                HttpStatus.BAD_REQUEST
            );
        }
        const file_directories = await this.file_dir_service.get_by_account_id(account.id);
        // Names may have spaces (#527): `?table=Job%20Hunt`
        const file_directory = table_named(file_directories, file_name);

        if (!file_directory) {
            throw new HttpException('File name not found', HttpStatus.BAD_REQUEST);
        }
        assert_key_allows(account.key_scope, file_directory.id, op);

        return file_directory.id;
    }

    @Get('get')
    async grid_as_json(@Request() req) {
        const file_id = await this.get_file_id(req.user, req.query.table);

        const params = Object.assign({}, req.query);
        const format = req.query.format;

        return await this.web_file_service.external_get_rows(req.user, file_id, params, format);
    }

    @Post('search')
    async grid_as_json_search(@Request() req) {
        const file_id = await this.get_file_id(req.user, req.query.table);
        const params = Object.assign({}, req.query);
        const format = req.query.format;
        params.filters = req.body;

        return await this.web_file_service.external_get_rows(req.user, file_id, params, format);
    }

    // Filters, sort, field selection and cursor paging in a JSON body (#141)
    @Post('query')
    @HttpCode(HttpStatus.OK)
    async query_rows(@Request() req) {
        const file_id = await this.get_file_id(req.user, req.query.table);
        return await this.web_file_service.external_query_rows(
            req.user,
            file_id,
            req.body,
            req.query.format,
            req.query.expand
        );
    }

    // The number of rows matching the same filters as /query (#141)
    @Post('count')
    @HttpCode(HttpStatus.OK)
    async count_rows(@Request() req) {
        const file_id = await this.get_file_id(req.user, req.query.table);
        return await this.web_file_service.external_count_rows(
            req.user,
            file_id,
            req.body,
            req.query.format
        );
    }

    // Count, sum, average, min and max, of all matching rows or per group (#541)
    @Post('aggregate')
    @HttpCode(HttpStatus.OK)
    async aggregate_rows(@Request() req) {
        const file_id = await this.get_file_id(req.user, req.query.table);
        return await this.web_file_service.external_aggregate_rows(
            req.user,
            file_id,
            req.body,
            req.query.format
        );
    }

    @Post('create')
    async grid_as_json_create_rows(@Request() req) {
        const file_id = await this.get_file_id(req.user, req.query.table, 'add');
        const format = req.query.format;

        return await this.web_file_service.external_create_rows(
            req.user,
            file_id,
            req.body,
            format
        );
    }

    @Put('update')
    async grid_as_json_update(@Request() req) {
        const file_id = await this.get_file_id(req.user, req.query.table, 'change');
        const format = req.query.format;

        return await this.web_file_service.external_update_rows(
            req.user,
            file_id,
            req.body,
            format
        );
    }

    // An OpenAPI 3 spec for one table (#139)
    @Get('openapi')
    async table_openapi(@Request() req) {
        const account = api_key_account(req.user);
        // A read: the spec's examples hold one of the table's rows
        const file_id = await this.get_file_id(req.user, req.query.table);
        return await this.web_file_service.table_openapi(
            account.id,
            file_id,
            public_api_base_url(req)
        );
    }

    @Post('delete')
    async grid_as_json_delete(@Request() req) {
        const file_id = await this.get_file_id(req.user, req.query.table, 'change');

        return await this.web_file_service.external_delete_rows(req.user, file_id, req.body);
    }

    // A table's webhooks, for a read-write key that reaches the table (#494), so an app can
    // register its own. Only that table's: never the account's "every table" ones.
    @Get('webhooks')
    async list_webhooks(@Request() req) {
        const account = api_key_account(req.user);
        const file_id = await this.get_file_id(req.user, req.query.table, 'webhooks');
        return await this.webhook_service.list_for_table(account.id, file_id);
    }

    /** Body: `{ url, events, enabled? }`. The answer holds the signing secret, shown only here. */
    @Post('webhooks')
    async create_webhook(@Request() req) {
        const account = api_key_account(req.user);
        const file_id = await this.get_file_id(req.user, req.query.table, 'webhooks');
        return await this.webhook_service.create_for_table(account.id, file_id, req.body);
    }

    @Delete('webhooks/:id')
    async delete_webhook(@Param('id') id: string, @Request() req) {
        const account = api_key_account(req.user);
        const file_id = await this.get_file_id(req.user, req.query.table, 'webhooks');
        return await this.webhook_service.remove_for_table(account.id, file_id, id);
    }
}

// What the app gets back for a table or folder name the backend refuses (#526): the global
// ValidationPipe's error, answered by AllExceptionFilter, must carry the validator's message so
// the app can show why (the frontend's `error_manager.refusal_msg`).
import { ArgumentMetadata, ValidationPipe } from '@nestjs/common';
import { AllExceptionFilter } from '@app/all-exception.filter';
import logger from '@app/logger';
import { validate_file_dir_msg } from '@app/core/helpers/validators';
import { FileDirectoryCreateDto } from './file-directory-create.dto';
import { FileDirectoryUpdateDto } from './file-directory-update.dto';

// The pipe as main.ts sets it up
const pipe = new ValidationPipe({ transform: true, whitelist: true });

async function answer_for(metatype: any, body: any) {
    const metadata: ArgumentMetadata = { type: 'body', metatype };
    let error: any = null;
    try {
        await pipe.transform(body, metadata);
    } catch (ex) {
        error = ex;
    }
    if (!error) return null;
    let sent: any = null;
    let status_sent = 0;
    const res: any = {
        status: (s: number) => {
            status_sent = s;
            return res;
        },
        json: (b: any) => {
            sent = b;
            return res;
        },
        setHeader: () => res
    };
    const host: any = {
        switchToHttp: () => ({ getRequest: () => ({}), getResponse: () => res })
    };
    new AllExceptionFilter().catch(error, host);
    return { status: status_sent, body: sent };
}

describe('a refused table or folder name', () => {
    beforeEach(() => {
        jest.spyOn(logger, 'error').mockImplementation(() => logger);
    });
    afterEach(() => jest.restoreAllMocks());

    it('renaming answers 400 with the allowed characters', async () => {
        const res = await answer_for(FileDirectoryUpdateDto, {
            id: 1,
            account_id: 1,
            name: 'Job Hunt!'
        });
        expect(res.status).toBe(400);
        expect(res.body.message).toBe(validate_file_dir_msg());
    });

    it('creating a table or folder answers the same', async () => {
        for (const type of ['file', 'dir']) {
            const res = await answer_for(FileDirectoryCreateDto, {
                account_id: 1,
                name: 'Job.Hunt',
                type
            });
            expect(res.status).toBe(400);
            expect(res.body.message).toBe(validate_file_dir_msg());
        }
    });

    it('a name of only spaces is refused (#527)', async () => {
        const res = await answer_for(FileDirectoryCreateDto, {
            account_id: 1,
            name: '   ',
            type: 'file'
        });
        expect(res.status).toBe(400);
    });

    it('a good name passes', async () => {
        for (const name of ['Job_Hunt-2', 'Job Hunt']) {
            const res = await answer_for(FileDirectoryUpdateDto, { id: 1, account_id: 1, name });
            expect(res).toBeNull();
        }
    });
});

describe('a table or folder name with spaces (#527)', () => {
    it('is trimmed at the ends and kept inside, creating and renaming', async () => {
        for (const metatype of [FileDirectoryCreateDto, FileDirectoryUpdateDto]) {
            const dto = await pipe.transform(
                { id: 1, account_id: 1, name: '  Job  Hunt ', type: 'file' },
                { type: 'body', metatype }
            );
            expect(dto.name).toBe('Job  Hunt');
        }
    });
});

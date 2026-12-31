import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import env from '@app/env';
import { Session } from '@app/core/session/session.entity';

jest.mock('@app/application/web-file/web-file.service', () => ({ WebFileService: class {} }));
jest.mock('@app/application/file-directory/file-directory.service', () => ({
    FileDirectoryService: class {}
}));
jest.mock('@app/application/account/account.service', () => ({ AccountService: class {} }));

// The controller reads the file share when it's loaded, so it has to be set before that
const share = fs.mkdtempSync(path.join(os.tmpdir(), 'upload-spec-'));
const temp_dir = path.join(share, 'temp');
const old_env = { share: env.HORIZON_FILE_SHARE, fs: env.IS_HORIZON_FS };
env.HORIZON_FILE_SHARE = share;
const { WebFileController } =
    require('./web-file.controller') as typeof import('./web-file.controller');

const USER = Object.assign(new Session(), { account_id: 7 });

function setup() {
    const web_file_service = {
        check_upload: jest.fn(async () => undefined),
        file_upload: jest.fn(async () => undefined)
    };
    const file_dir_service = { create: jest.fn(async () => ({ id: 42 })) };
    const account_service = { get: jest.fn(async () => ({ id: USER.account_id })) };
    const controller = new WebFileController(
        web_file_service as any,
        file_dir_service as any,
        account_service as any
    );

    // What multer leaves behind before the handler runs
    const file_path = path.join(temp_dir, 'acct-7_1.csv');
    fs.writeFileSync(file_path, 'a,b\n1,2\n');
    const file = { path: file_path, filename: 'acct-7_1.csv', size: 8 };
    const upload = (body: any = { new_name: 'people' }) =>
        controller.web_file_file_upload(file, body, { user: USER });

    return { controller, web_file_service, file_dir_service, account_service, file_path, upload };
}

beforeEach(() => {
    fs.mkdirSync(temp_dir, { recursive: true });
    env.IS_HORIZON_FS = 'true';
});

afterAll(() => {
    env.HORIZON_FILE_SHARE = old_env.share;
    env.IS_HORIZON_FS = old_env.fs;
    fs.rmSync(share, { recursive: true, force: true });
});

describe('WebFileController file_upload without a file', () => {
    // A request that isn't multipart can come with no body at all
    it.each([{ new_name: 'people' }, undefined])(
        'gets a 400 and makes no table: body %j',
        async body => {
            const { controller, web_file_service, file_dir_service } = setup();
            await expect(
                controller.web_file_file_upload(undefined, body, { user: USER })
            ).rejects.toMatchObject({ status: 400 });
            expect(file_dir_service.create).not.toHaveBeenCalled();
            expect(web_file_service.file_upload).not.toHaveBeenCalled();
        }
    );
});

describe('WebFileController file_upload temp file', () => {
    it('is kept for the processor once the job is queued', async () => {
        const { upload, file_path } = setup();
        await expect(upload()).resolves.toBe(42);
        expect(fs.existsSync(file_path)).toBe(true);
    });

    const failures: [string, (s: ReturnType<typeof setup>) => void][] = [
        ['the account lookup', s => s.account_service.get.mockRejectedValue(new Error('no'))],
        ['the plan check', s => s.web_file_service.check_upload.mockRejectedValue(new Error('no'))],
        ['creating the table', s => s.file_dir_service.create.mockRejectedValue(new Error('no'))],
        ['queueing the job', s => s.web_file_service.file_upload.mockRejectedValue(new Error('no'))]
    ];

    it.each(failures)('is removed when %s fails', async (_step, fail) => {
        const s = setup();
        fail(s);
        await expect(s.upload()).rejects.toThrow('no');
        expect(fs.existsSync(s.file_path)).toBe(false);
    });

    it.each([{ new_name: '' }, {}])('is removed when the name is refused: %j', async body => {
        const { upload, file_path, file_dir_service } = setup();
        await expect(upload(body)).rejects.toThrow();
        expect(file_dir_service.create).not.toHaveBeenCalled();
        expect(fs.existsSync(file_path)).toBe(false);
    });

    it('is removed by a server that takes no uploads', async () => {
        const { upload, file_path } = setup();
        env.IS_HORIZON_FS = 'false';
        await expect(upload()).rejects.toThrow('horizon-fs');
        expect(fs.existsSync(file_path)).toBe(false);
    });
});

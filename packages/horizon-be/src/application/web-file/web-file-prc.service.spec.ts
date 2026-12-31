import { WebFilePrcService } from './web-file-prc.service';
import { TrackingManager } from '@app/core/tracking/tracking.manager';

jest.mock('@app/logger', () => ({
    __esModule: true,
    default: { debug: jest.fn(), info: jest.fn(), error: jest.fn() }
}));
// Stand-ins below; the real ones pull in TypeORM and ESM-only packages
jest.mock('../file-directory/file-directory.service', () => ({}));
jest.mock('../account/account.service', () => ({}));
jest.mock('./web-file-prc-notify.service', () => ({}));
jest.mock('../url-import/url-import.service', () => ({ URL_JOB_EVENTS: {} }));
jest.mock('../account-export/account-export.service', () => ({}));

const job = { id: 3, account_id: 7, file_id: 11, file_name: 'a.csv', restarts: 0 };

function setup(account: any) {
    const file = { id: 11, account_id: 7, status: 'PENDING', deleted: false };
    const web_file_manager = { delete_dg: jest.fn(async () => undefined) };
    const file_directory_svc = {
        get_by_id: jest.fn(async () => file),
        update: jest.fn(async () => undefined)
    };
    const csv_processor = { csv_to_data_grid: jest.fn(async () => undefined) };
    const job_manager = { update: jest.fn(async () => undefined) };
    const notify = { job_complete: jest.fn(), job_error: jest.fn() };
    const svc = new WebFilePrcService(
        { get: jest.fn(async () => account) } as any,
        web_file_manager as any,
        file_directory_svc as any,
        csv_processor as any,
        job_manager as any,
        {} as any,
        notify as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        // The real lock check, with no databases behind it
        new TrackingManager({} as any, {} as any, {} as any)
    );
    const remove_file = jest.spyOn(svc, 'remove_file').mockImplementation(() => undefined);
    return { svc, web_file_manager, file_directory_svc, csv_processor, job_manager, remove_file };
}

describe('WebFilePrcService CSV uploads and the account lock (#560)', () => {
    it('loads nothing into a locked account and leaves the table in ERROR', async () => {
        const s = setup({ id: 7, locked: true, locked_reason: 'unpaid' });
        await s.svc.file_process(job);
        expect(s.web_file_manager.delete_dg).not.toHaveBeenCalled();
        expect(s.csv_processor.csv_to_data_grid).not.toHaveBeenCalled();
        expect(s.file_directory_svc.update).toHaveBeenCalledWith(11, {
            status: 'ERROR',
            status_reason: 'File process error - Account locked: unpaid'
        });
        expect(s.job_manager.update).toHaveBeenCalledWith(3, {
            status: 'ERROR',
            status_reason: 'Account locked: unpaid'
        });
        expect(s.remove_file).toHaveBeenCalled();
    });

    it('loads the file for an account that is only read-only, as before', async () => {
        const s = setup({ id: 7, locked: false, plan_state: 'read_only' });
        await s.svc.file_process(job);
        expect(s.csv_processor.csv_to_data_grid).toHaveBeenCalled();
    });
});

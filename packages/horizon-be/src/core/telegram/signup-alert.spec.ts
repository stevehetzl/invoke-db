import { alert_signup } from './signup-alert';
import { send_telegram, telegram_configured } from './telegram';

jest.mock('./telegram', () => ({
    telegram_configured: jest.fn(() => true),
    send_telegram: jest.fn(async () => undefined)
}));

const send = send_telegram as jest.Mock;
const configured = telegram_configured as jest.Mock;

describe('alert_signup', () => {
    beforeEach(() => send.mockClear());

    it('names the account and how it signed up', async () => {
        await alert_signup({ id: 41, email: 'new@x.com' }, 'google');
        expect(send).toHaveBeenCalledTimes(1);
        expect(send.mock.calls[0][0]).toContain('new@x.com');
        expect(send.mock.calls[0][0]).toContain('41');
        expect(send.mock.calls[0][0]).toContain('google');
    });

    it('says a password signup is not verified yet', async () => {
        await alert_signup({ id: 41, email: 'new@x.com' }, 'password');
        expect(send.mock.calls[0][0]).toContain('not verified yet');
    });

    it('sends nothing when Telegram is not set up', async () => {
        configured.mockReturnValueOnce(false);
        await alert_signup({ id: 41, email: 'new@x.com' }, 'password');
        expect(send).not.toHaveBeenCalled();
    });

    it('does not throw when Telegram fails', async () => {
        send.mockRejectedValueOnce(new Error('down'));
        await expect(alert_signup({ id: 41, email: 'a@x.com' }, 'github')).resolves.toBeUndefined();
    });
});

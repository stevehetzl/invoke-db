import logger from '@app/logger';
import { send_telegram, telegram_configured } from './telegram';

/**
 * Tells the owner's Telegram chat about a new account. `via` is how it signed up ("password",
 * "google", "github"). Never throws, so callers don't wait for it: a signup must not fail or slow
 * down because Telegram did. No-signup demo accounts (#333) don't send one.
 */
export async function alert_signup(account: { id: number; email: string }, via: string) {
    if (!telegram_configured()) return;
    const note = via === 'password' ? 'password, email not verified yet' : via;
    try {
        await send_telegram(
            `InvokeDB: new signup\n\nEmail: ${account.email}\nAccount: ${account.id}\nSigned up with: ${note}`
        );
    } catch (err) {
        logger.error(`signup alert for account ${account.id}: Telegram failed: ${err?.message}`);
    }
}

/** True when an `expired_datetime` column (sessions, reset tokens) is in the past of `now`. */
export function is_expired(expired_datetime: Date, now: number = Date.now()) {
    return !!expired_datetime && new Date(expired_datetime).getTime() < now;
}

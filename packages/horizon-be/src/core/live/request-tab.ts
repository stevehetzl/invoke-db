import { AsyncLocalStorage } from 'async_hooks';

// The browser tab a request came from (#458), for the length of the request, so the live-change
// messages it causes can name it without every caller passing it down. Set by
// `RequestTabInterceptor`; null outside a request (the job processor) and for callers that
// don't send the header (API keys, MCP).
const storage = new AsyncLocalStorage<{ tab: string | null }>();

export function run_with_tab<T>(tab: string | null, fn: () => T): T {
    return storage.run({ tab }, fn);
}

export function current_tab(): string | null {
    const store = storage.getStore();
    return store ? store.tab : null;
}

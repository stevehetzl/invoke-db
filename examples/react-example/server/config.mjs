// The server's settings, from the environment (deploy/compose.yaml sets them from prod.env).

export function readConfig(env = process.env) {
  const basePath = (env.BASE_PATH ?? '/react-example').replace(/\/+$/, '');
  return {
    port: Number(env.PORT || 8080),
    basePath,
    // More paths that take webhook deliveries, comma-separated. By default the one the app had
    // before it became react-example (#398): the account's webhook still points there, and
    // InvokeDB's sender doesn't follow redirects. "off" (or empty) for none.
    extraWebhookPaths:
      env.EXTRA_WEBHOOK_PATHS === 'off'
        ? []
        : (env.EXTRA_WEBHOOK_PATHS ?? '/react-demo/webhook')
            .split(',')
            .map(p => p.trim().replace(/\/+$/, ''))
            .filter(Boolean),
    // The account's /api/v1. In production the compose network's http://api:8001/api/v1.
    invokedbUrl: env.INVOKEDB_BASE_URL || 'http://127.0.0.1:8001/api/v1',
    // The demo account's read-write key for its three tables, and the webhook's secret
    // (setup.mjs prints both). Without a key the API answers 503; without a secret every
    // webhook delivery is refused.
    apiKey: env.INVOKEDB_API_KEY || '',
    webhookSecret: env.INVOKEDB_WEBHOOK_SECRET || '',
    // Nightly reset to the seed data, at this hour UTC; "off" turns it off
    resetHourUtc: env.RESET_HOUR_UTC === 'off' ? null : Number(env.RESET_HOUR_UTC ?? 4),
    // Behind Caddy: take the client's IP from X-Forwarded-For
    trustProxy: env.TRUST_PROXY === '1' || env.TRUST_PROXY === 'true',
    staticDir: env.STATIC_DIR || new URL('../dist', import.meta.url).pathname,
    // The Angular version of the desk (examples/angular-example, #396): its own path and
    // build, the same API, feed and data. ANGULAR_BASE_PATH=off leaves it out.
    angular:
      env.ANGULAR_BASE_PATH === 'off'
        ? null
        : {
            basePath: (env.ANGULAR_BASE_PATH ?? '/angular-example').replace(/\/+$/, ''),
            staticDir:
              env.ANGULAR_STATIC_DIR ||
              new URL('../../angular-example/dist/browser', import.meta.url).pathname
          }
  };
}

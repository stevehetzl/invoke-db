// UI smoke test for horizon-fe:
//   node scripts/ui-smoke.mjs [--out out.json] [--headed] [--keep] [--bundled] [--artifacts dir] [--trace]
//
// Drives the installed Chrome (Playwright, no browser download) through the main user flows:
// render the public site's pages, log in, check the onboarding checklist, upload a CSV, open it on
// a phone (the drill-down list, the cards, and the grid with its frozen first column and row sheet
// on a wide table, #510-#512), sort / filter / edit cells in the grid, add and remove
// columns, change a column type (a background job whose progress arrives over the websocket),
// open the table's API docs and "Try it" on Get, see rows written through /api/v1 appear in the
// open grid with no click (#458), add / test / disable / delete a webhook, ask the
// table a question (#149, against a stub of the Anthropic API on the smoke stack), make a read-only table-scoped API key on the account page, call /api/v1 with it and revoke it (#138), start (and cancel) the two-factor setup (#214), make (and delete) a table
// from a template (saving a grid view of it, a kanban view where a card is dragged and a
// chart view, #146, and a calendar view, #211) and one from a URL (a CSV on GitHub, so it needs internet), add a link column
// to a tasks table, fill a cell from its picker and open the linked table (#147), check the
// schema diagram draws both tables and the link and opens a table (#208), generate rows
// and make a table from a description (#148; only against the Anthropic stub, so skipped against
// production), switch the theme to dark and light and back (#290), then delete the table
// through the UI and log out. Stops at the first failing step and saves a screenshot.
//
// URLs come from the same env vars the apps use, so load an env file first. Best run against
// the throwaway stack described in .agents/skills/verify-frontend/SKILL.md, not your own data:
//   HORIZON_ENV_FILE=<smoke.env> bash -c 'source scripts/env.sh && node scripts/ui-smoke.mjs'
//
// Production (e2e.yml, #90): the HORIZON_*_PUB_* URLs point at invokedb.com, SMOKE_EMAIL and
// SMOKE_PASSWORD name the test account (default demo@invokedb.com / password), --bundled uses
// Playwright's own Chromium instead of the installed Chrome, and --artifacts keeps the failure
// screenshot in that folder (password and API key fields masked). --trace also saves a Playwright
// trace there on failure; it holds the password, session token and API key, so only use it
// locally, never in a workflow (the repo's artifacts are public). Every run starts by deleting any table left
// from an earlier run and, on failure, deletes the one it made.
//
// --out writes the observations (grid contents, headers, websocket events) as JSON, with no
// IDs or tokens, so a run before and after a frontend change can be diffed directly.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { chromium, devices } from 'playwright';

const args = process.argv.slice(2);
const flag = name => args.includes(name);
const opt = name => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);

const env = process.env;
// One frontend: the public site at /, the signed-in app under /db (/app until #413)
const FE_URL = env.HORIZON_FE_PUB_HTTP_URL || 'http://127.0.0.1:8000';
const APP_URL = `${FE_URL}/db`;
const BE_URL = env.HORIZON_BE_PUB_HTTP_URL || 'http://127.0.0.1:8001';
const API_URL = env.HORIZON_API_PUB_HTTP_URL || `${BE_URL}/api`;
const WS_URL = env.HORIZON_SB_PUB_WS_URL || 'ws://127.0.0.1:9000';
const EMAIL = env.SMOKE_EMAIL || 'demo@invokedb.com';
const PASSWORD = env.SMOKE_PASSWORD || 'password';
const TABLE = 'ui_smoke_people';
const TEMPLATE_TABLE = 'ui_smoke_tasks';
const URL_TABLE = 'ui_smoke_todo';
// The table a link column (#147) points to, made from the tasks template
const LINK_TABLE = 'ui_smoke_link_tasks';
const LINKED_TASK = 'Write the launch post';
// A table from a description (#148)
const AI_TABLE = 'ui_smoke_ai_table';
// A table wide and long enough for the phone grid to scroll both ways (#511, #516)
const WIDE_TABLE = 'ui_smoke_wide';
// A public CSV for "Table from URL" (#144): this repo's own sample data on GitHub, at
// INVOKEDB_RAW_REF (a branch or commit, #408); in GitHub Actions the PR's branch or the commit
// tested; `main` otherwise
const RAW_REF =
    process.env.INVOKEDB_RAW_REF || process.env.GITHUB_HEAD_REF || process.env.GITHUB_SHA || 'main';
const URL_SOURCE = `https://raw.githubusercontent.com/stevehetzl/invoke-db/${RAW_REF}/examples/sample-data/todo.csv`;
const OUT = opt('--out');
const ARTIFACTS = opt('--artifacts');
if (ARTIFACTS) fs.mkdirSync(ARTIFACTS, { recursive: true });
const SHOT_DIR = ARTIFACTS || fs.mkdtempSync(path.join(os.tmpdir(), 'ui-smoke-'));

const CSV = 'name,age,joined\nalice,30,2020-01-02\nbob,41,2021-05-06\ncarol,25,2019-12-31\n';

// Ask your data (#149): on the smoke stack, a stub of the Anthropic Messages API where
// smoke-env.sh's ANTHROPIC_BASE_URL points. Its first reply reads every row (run_query with no
// filters), the next says how many there are.
const AI_STUB_URL = 'http://127.0.0.1:8197';
let ai_stub = null;

// The stub's answer to a structured-output request (#148): a table design, or the rows the
// prompt asks for ("Generate exactly N new rows."), text values "<column> <n>"
function ai_stub_json(body) {
    const props = body.output_config.format.schema.properties || {};
    // A cleanup scan (#206): the last two rows it was sent are near-duplicates
    if (props.spellings) {
        const prompt = String(body.messages?.[0]?.content || '');
        const sent = JSON.parse(prompt.slice(prompt.indexOf('{'))).rows?.rows || [];
        const ns = sent.slice(-2).map(r => r[0]);
        return {
            spellings: [],
            near_duplicates: ns.length === 2 ? [{ rows: ns, reason: 'Stub' }] : []
        };
    }
    if (props.columns) {
        return {
            table_name: 'stub_table',
            columns: [
                { name: 'Name', type: 'string' },
                { name: 'Amount', type: 'number' },
                { name: 'Date', type: 'date' }
            ]
        };
    }
    const prompt = String(body.messages?.[0]?.content || '');
    const item = props.rows.items.properties;
    // Pasted text (#207): one row per line, the line as the first text column
    const pasted = /<pasted_text>\n([\s\S]*)\n<\/pasted_text>/.exec(prompt);
    if (pasted) {
        const field = Object.keys(item).find(f => item[f].anyOf[0].type === 'string');
        return {
            rows: pasted[1]
                .split('\n')
                .map(line => line.trim())
                .filter(Boolean)
                .map(line => ({ [field]: line }))
        };
    }
    const n = Number((/exactly (\d+) new rows/.exec(prompt) || [])[1] || 0);
    const rows = [];
    for (let i = 0; i < n; i++) {
        const row = {};
        for (const [field, schema] of Object.entries(item)) {
            const typed = schema.anyOf[0];
            const label = String(schema.description).split(' (')[0];
            row[field] =
                typed.type === 'number'
                    ? i + 1
                    : typed.format === 'date'
                      ? `2026-01-0${(i % 9) + 1}`
                      : `${label} ${i + 1}`;
        }
        rows.push(row);
    }
    return { rows };
}
if (env.ANTHROPIC_BASE_URL === AI_STUB_URL) {
    ai_stub = http.createServer((req, res) => {
        let raw = '';
        req.on('data', c => (raw += c));
        req.on('end', () => {
            let body = {};
            try {
                body = JSON.parse(raw);
            } catch {}
            const last = (body.messages || []).at(-1);
            const result = Array.isArray(last?.content)
                ? last.content.find(c => c.type === 'tool_result')
                : null;
            const structured = !!body.output_config?.format;
            const content = structured
                ? [{ type: 'text', text: JSON.stringify(ai_stub_json(body)) }]
                : result
                  ? [
                        {
                            type: 'text',
                            text: `Stub: ${JSON.parse(result.content).total_matching} rows match`
                        }
                    ]
                  : // "change ..." asks for an edit (#204): upper-case every name
                    /^change /i.test(String(body.messages?.[0]?.content || ''))
                    ? [
                          {
                              type: 'tool_use',
                              id: 'toolu_ui_smoke',
                              name: 'propose_edit',
                              input: {
                                  summary: 'Upper-case the names',
                                  changes: [{ column: 'name', op: 'upper' }]
                              }
                          }
                      ]
                    : // "add ..." asks for rows (#234): propose 2 of them
                      /^add /i.test(String(body.messages?.[0]?.content || ''))
                      ? [
                            {
                                type: 'tool_use',
                                id: 'toolu_ui_smoke',
                                name: 'propose_rows',
                                input: { count: 2, description: 'two more people' }
                            }
                        ]
                      : [{ type: 'tool_use', id: 'toolu_ui_smoke', name: 'run_query', input: {} }];
            res.setHeader('Content-Type', 'application/json');
            res.end(
                JSON.stringify({
                    id: 'msg_ui_smoke',
                    type: 'message',
                    role: 'assistant',
                    model: body.model,
                    content,
                    stop_reason: structured || result ? 'end_turn' : 'tool_use',
                    stop_sequence: null,
                    usage: { input_tokens: 50, output_tokens: 5 }
                })
            );
        });
    });
    await new Promise((resolve, reject) => {
        ai_stub.once('error', reject);
        ai_stub.listen(8197, '127.0.0.1', resolve);
    });
}

const results = { steps: {}, observed: {}, ws_events: [], page_errors: [] };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const pad = n => String(n).padStart(2, '0');

function check(cond, msg) {
    if (!cond) throw new Error(msg);
}

// ---------- backend helpers (setup, cleanup, and checking what the UI saved) ----------

async function be(method, url_path, { token, body } = {}) {
    const headers = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(BE_URL + url_path, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body)
    });
    const text = await res.text();
    let data;
    try {
        data = JSON.parse(text);
    } catch {
        data = text;
    }
    if (!res.ok) throw new Error(`${method} ${url_path} -> ${res.status} ${text.slice(0, 200)}`);
    return data;
}

async function be_session() {
    const session = await be('POST', '/auth/login', { body: { email: EMAIL, password: PASSWORD } });
    const me = await be('GET', `/auth/authorize?token=${session.token}`);
    return { token: session.token, account_id: me.id };
}

async function find_tables(s, name = TABLE) {
    const dirs = await be('GET', `/file-directory?account_id=${s.account_id}`, { token: s.token });
    return dirs.filter(d => d.name === name);
}

async function delete_leftover_tables() {
    const s = await be_session();
    const ids = [
        ...(await find_tables(s)),
        ...(await find_tables(s, TEMPLATE_TABLE)),
        ...(await find_tables(s, URL_TABLE)),
        ...(await find_tables(s, LINK_TABLE)),
        ...(await find_tables(s, AI_TABLE)),
        ...(await find_tables(s, WIDE_TABLE))
    ].map(d => d.id);
    if (ids.length) {
        console.log(
            `     removing ${ids.length} leftover "${TABLE}"/"${TEMPLATE_TABLE}"/"${URL_TABLE}"/"${LINK_TABLE}"/"${AI_TABLE}"/"${WIDE_TABLE}" table(s)`
        );
        await be('POST', '/file-directory/batch_delete', { token: s.token, body: { ids } });
    }
    await be('GET', `/auth/logout?token=${s.token}`);
}

// Uploads a CSV as a table through the backend and waits for it to be processed; answers its id
async function be_upload(s, name, csv) {
    const form = new FormData();
    form.append('file', new Blob([csv], { type: 'text/csv' }), `${name}.csv`);
    form.append('new_name', name);
    form.append('account_id', String(s.account_id));
    const res = await fetch(`${BE_URL}/web-file/file_upload`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${s.token}` },
        body: form
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`upload of ${name} -> ${res.status} ${text.slice(0, 200)}`);
    const id = Number(JSON.parse(text));
    const end = Date.now() + 40000;
    while (Date.now() < end) {
        const dir = (await find_tables(s, name)).find(d => d.id === id);
        if (dir && dir.status !== 'PENDING' && dir.status !== 'PROCESSING') {
            check(!/ERROR|FAIL/i.test(dir.status || ''), `the upload of ${name}: ${dir.status}`);
            return id;
        }
        await sleep(500);
    }
    throw new Error(`timed out waiting for the upload of ${name}`);
}

// Rows as the backend stores them, keyed by header name instead of field id
async function be_table(s, file_id) {
    const cols = await be('POST', `/web-file/data_grid_column/${file_id}?skip=0&limit=50`, {
        token: s.token,
        body: {}
    });
    const rows = await be('POST', `/web-file/data_grid_row/${file_id}?skip=0&limit=50`, {
        token: s.token,
        body: {}
    });
    const named = cols.data.filter(c => c.field !== 'row_num');
    return {
        columns: named.map(c => ({ name: c.headerName, type: c.col_type, indexed: !!c.indexed })),
        rows: rows.data.map(r => Object.fromEntries(named.map(c => [c.headerName, r[c.field]])))
    };
}

// ---------- browser helpers ----------

let page;

async function step(name, fn) {
    const t0 = Date.now();
    try {
        await fn();
        results.steps[name] = 'ok';
        console.log(`ok   ${name} (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
    } catch (ex) {
        results.steps[name] = `FAIL: ${ex.message.split('\n')[0]}`;
        const shot = path.join(SHOT_DIR, `${name}.png`);
        // Masked: in CI the screenshot is a public artifact
        const mask = page
            ? [
                  page.locator(
                      'input[type=password], .api-key-secret, .onboarding-key code, .onboarding-command, .webhook-secret input, .two-factor-secret, .two-factor-qr'
                  )
              ]
            : [];
        if (page) await page.screenshot({ path: shot, mask }).catch(() => {});
        console.log(`FAIL ${name}\n      ${ex.message.split('\n').slice(0, 6).join('\n      ')}`);
        console.log(`      screenshot: ${shot}`);
        throw ex;
    }
}

const grid = () => page.locator('.el-tab-pane:visible .h-data-grid');

// A button of the grid's top bar (api, webhooks, ask): on the bar, or under the More (…)
// menu when the bar is too narrow for it (#297), as in this window with the tables pane open
async function click_top_bar(name) {
    const on_bar = grid().locator(`.${name === 'ask' ? 'ask-data' : name}-button button`);
    if ((await on_bar.count()) > 0) return on_bar.click();
    await grid().locator('.more-button button').click();
    await page.locator(`.more-menu .more-${name}:visible`).click();
}

// Header labels in display order (excluding the row number column)
async function headers() {
    const labels = await grid()
        .locator('.ag-header-row .ag-header-cell .grid-header.read .grid-header-label')
        .allInnerTexts();
    return labels.map(l => l.trim()).filter(l => l !== 'Row');
}

async function col_id(header_name) {
    const cells = grid().locator('.ag-header-row .ag-header-cell');
    const n = await cells.count();
    for (let i = 0; i < n; i++) {
        const label = await cells
            .nth(i)
            .locator('.grid-header-label')
            .innerText()
            .catch(() => '');
        if (label.trim() === header_name) return cells.nth(i).getAttribute('col-id');
    }
    throw new Error(`no column header "${header_name}" (have: ${(await headers()).join(', ')})`);
}

// Visible grid rows as objects keyed by header name, in display order
async function grid_rows() {
    const names = await headers();
    const ids = [];
    for (const n of names) ids.push(await col_id(n));
    // Body rows by row-index, wherever ag-grid puts them (since v33 they aren't all inside
    // .ag-center-cols-container); a row split across containers is merged
    return grid()
        .locator('.ag-row[row-index]')
        .evaluateAll(
            (rows, { names, ids }) => {
                const by_index = new Map();
                for (const r of rows) {
                    const i = Number(r.getAttribute('row-index'));
                    const row = by_index.get(i) || {};
                    names.forEach((n, k) => {
                        const cell = r.querySelector(`.ag-cell[col-id="${ids[k]}"]`);
                        if (cell) row[n] = cell.innerText.trim();
                        else if (!(n in row)) row[n] = null;
                    });
                    by_index.set(i, row);
                }
                return [...by_index.entries()].sort((a, b) => a[0] - b[0]).map(e => e[1]);
            },
            { names, ids }
        );
}

async function wait_rows(pred, what, timeout = 15000) {
    const end = Date.now() + timeout;
    let rows;
    while (Date.now() < end) {
        rows = await grid_rows().catch(() => null);
        if (rows && rows.length && pred(rows)) return rows;
        await sleep(250);
    }
    throw new Error(`timed out waiting for ${what}; grid shows ${JSON.stringify(rows)}`);
}

async function wait_idle() {
    // The grid shows an overlay while saving columns or while a background job runs
    await grid().locator('.grid-processing-overlay').waitFor({ state: 'hidden', timeout: 30000 });
    await grid().locator('.column-overlay').waitFor({ state: 'hidden', timeout: 30000 });
}

// In edit-columns mode the header labels become inputs; find a header cell by its input's value
async function edit_header(name) {
    const cells = grid().locator('.ag-header-row .ag-header-cell');
    const values = await cells.evaluateAll(els =>
        els.map(e => {
            const input = e.querySelector('.grid-header-input input');
            return input ? input.value : null;
        })
    );
    const i = values.indexOf(name);
    check(i >= 0, `no editable "${name}" header (have: ${values.filter(v => v !== null)})`);
    return cells.nth(i);
}

// Each area's global stylesheet is scoped to a class on <html> that the router sets, so both can
// be on the page at once (see router.js in horizon-fe). Returns the area class, the Element Plus
// primary colour, which marker selectors are loaded, and any rule with a marker that isn't
// scoped to its area.
const SITE_CSS = '.panel-box'; // only in the site stylesheet
const APP_CSS = '.h-data-grid'; // only in the app stylesheet
const SCOPES = { [SITE_CSS]: ':where(html.site-area) ', [APP_CSS]: ':where(html.app-area) ' };
async function css_state() {
    return page.evaluate(scopes => {
        const loaded = new Set();
        const unscoped = [];
        // Split a selector list on its top-level commas (not those inside :where(), :not(), ...)
        const split = text => {
            const out = [];
            let depth = 0;
            let start = 0;
            for (let i = 0; i < text.length; i++) {
                if (text[i] === '(') depth++;
                else if (text[i] === ')') depth--;
                else if (text[i] === ',' && depth === 0) {
                    out.push(text.slice(start, i).trim());
                    start = i + 1;
                }
            }
            out.push(text.slice(start).trim());
            return out;
        };
        const walk = rules => {
            for (const rule of rules) {
                if (rule.cssRules) walk(rule.cssRules); // @media
                if (!rule.selectorText) continue;
                for (const selector of split(rule.selectorText)) {
                    for (const [marker, scope] of Object.entries(scopes)) {
                        if (!selector.includes(marker)) continue;
                        loaded.add(marker);
                        if (!selector.startsWith(scope)) unscoped.push(selector);
                    }
                }
            }
        };
        for (const sheet of document.styleSheets) {
            try {
                walk(sheet.cssRules);
            } catch {} // cross-origin CDN sheets
        }
        const html = document.documentElement;
        return {
            area: ['site-area', 'app-area'].filter(c => html.classList.contains(c)).join(),
            primary: getComputedStyle(html).getPropertyValue('--el-color-primary').trim(),
            loaded: [...loaded].sort(),
            unscoped: unscoped.slice(0, 5)
        };
    }, SCOPES);
}
function check_css(state, where, area, primary, marker) {
    check(state.area === area, `${where}: <html> has area class "${state.area}" (want ${area})`);
    check(
        state.primary === primary,
        `${where}: Element primary is ${state.primary} (want ${primary})`
    );
    check(state.loaded.includes(marker), `${where}: its own CSS (${marker}) isn't loaded`);
    check(!state.unscoped.length, `${where}: unscoped area CSS: ${state.unscoped}`);
}
const SITE_PRIMARY = '#409eff'; // Element Plus's default
const APP_PRIMARY = '#6858ab'; // element-theme.scss

// The app's open table tabs, the active one and the tree's selected item (#418)
async function app_state() {
    const texts = async selector =>
        (await page.locator(selector).allInnerTexts()).map(t => t.trim());
    return {
        tabs: await texts('.layout .el-tabs__item'),
        active: await texts('.layout .el-tabs__item.is-active'),
        selected: await texts('.layout .h-tree .tree-node.selected')
    };
}

function ws_events_since(i) {
    return results.ws_events.slice(i).map(e => e.event);
}

// ---------- the run ----------

await delete_leftover_tables();

const browser = await chromium.launch({
    channel: flag('--bundled') ? undefined : 'chrome',
    headless: !flag('--headed')
});
const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
const TRACE = ARTIFACTS && flag('--trace');
if (TRACE) await context.tracing.start({ screenshots: true, snapshots: true });
page = await context.newPage();
page.setDefaultTimeout(15000);
page.on('pageerror', e => results.page_errors.push(e.message.split('\n')[0]));
page.on('websocket', ws => {
    if (!ws.url().startsWith(WS_URL)) return; // skip webpack-dev-server's sockjs socket
    ws.on('framereceived', f => {
        try {
            const { action, payload } = JSON.parse(String(f.payload));
            if (action === 'directMessage' && payload && payload.event) {
                results.ws_events.push({ event: payload.event, at: Date.now() });
            }
        } catch {}
    });
});

const csv_path = path.join(SHOT_DIR, 'people.csv');
fs.writeFileSync(csv_path, CSV);

let file_id;
let be_s;
let failed = false;
// The account's API keys before this run (#138), so it revokes only the ones it made
let initial_key_ids = null;

try {
    await step('public_pages', async () => {
        const pages = {
            '/': '.home-page',
            '/pricing': '.pricing-page',
            '/contact': '.contact-page',
            '/create-account': '.create-account-page',
            '/forgot-password': '.forgot-password-page',
            '/tos': '.tos-page',
            '/privacy': '.privacy-page',
            '/login': '.login-page',
            '/docs/api': '.help-page'
        };
        results.observed.public_pages = {};
        for (const [p, root] of Object.entries(pages)) {
            await page.goto(FE_URL + p);
            await page.locator(root).first().waitFor();
            results.observed.public_pages[p] = await css_state();
            check_css(results.observed.public_pages[p], p, 'site-area', SITE_PRIMARY, SITE_CSS);
        }
        // The one header (#412), signed out: Docs, Agents, Pricing, then sign in and sign up
        results.observed.header_signed_out = (
            await page.locator('.top-header .top-header-nav a').allInnerTexts()
        ).map(t => t.trim());
        check(
            JSON.stringify(results.observed.header_signed_out) ===
                JSON.stringify(['Docs', 'Agents', 'Pricing', 'Sign in', 'Sign up']),
            `the signed-out header has ${JSON.stringify(results.observed.header_signed_out)}`
        );
        // The old help, Guide and Api addresses land on the Docs (#412)
        const redirects = {
            '/help': '/docs',
            '/help/api-keys': '/docs/api-keys',
            '/app/help/ai': '/docs/ai',
            '/app/guide': '/docs/getting-started',
            '/app/api': '/docs/api',
            // ...keeping the part of the topic a link pointed at (#413)
            '/app/api#query': '/docs/api#query'
        };
        for (const [from, to] of Object.entries(redirects)) {
            await page.goto(FE_URL + from);
            await page.waitForURL(u => u.pathname + u.hash === to, { timeout: 15000 });
            await page.locator('.help-page .help-body h1').first().waitFor();
        }
        // Signed out, the app sends you to the login page
        await page.goto(APP_URL);
        await page.waitForURL(u => u.pathname === '/login', { timeout: 15000 });
    });

    await step('login', async () => {
        await page.goto(`${FE_URL}/login`);
        await page.getByPlaceholder('Email').fill(EMAIL);
        await page.getByPlaceholder('Password').fill(PASSWORD);
        // Gone after a full page load: signing in should move to the app through the router
        await page.evaluate(() => (window.__ui_smoke_same_page = true));
        await page.locator('.login-button').click();
        await page.waitForURL(u => u.href.startsWith(APP_URL), { timeout: 30000 });
        await page
            .locator('.layout .account-menu-button .account-email', { hasText: EMAIL })
            .waitFor();
        results.observed.token_in_url = page.url().includes('token');
        check(!results.observed.token_in_url, `session token is in the URL: ${page.url()}`);
        results.observed.login_same_page = await page.evaluate(
            () => window.__ui_smoke_same_page === true
        );
        check(results.observed.login_same_page, 'signing in reloaded the page (want the router)');
        // Both areas' CSS is on the page now; only the app's applies
        results.observed.app_css = await css_state();
        check_css(results.observed.app_css, 'the app', 'app-area', APP_PRIMARY, APP_CSS);
        check(
            results.observed.app_css.loaded.includes(SITE_CSS),
            `the site's CSS isn't loaded after signing in (have ${results.observed.app_css.loaded})`
        );
        // The app moved from /app to /db (#413): an old link (a bookmark, an email, a Stripe
        // return URL) lands on the same page under /db, with its query and hash
        await page.goto(`${FE_URL}/app/account?section=usage#old-link`);
        await page.waitForURL(
            u =>
                u.pathname === '/db/account' &&
                u.searchParams.get('section') === 'usage' &&
                u.hash === '#old-link',
            { timeout: 15000 }
        );
        await page.goto(APP_URL);
        await page.locator('.layout .account-menu-button').waitFor();
    });

    // The onboarding checklist (#143), unless this account dismissed it: four steps; it makes a
    // read-only key (#138), shown once, and the command carries it; then it's folded away so it
    // covers nothing below. The keys this run makes are revoked in api_key_and_external_api.
    await step('onboarding_checklist', async () => {
        const s = await be_session();
        const view = await be('GET', '/onboarding', { token: s.token });
        const keys_before = await be('GET', '/api-key', { token: s.token });
        initial_key_ids = new Set((keys_before.keys || []).map(k => k.id));
        await be('GET', `/auth/logout?token=${s.token}`).catch(() => {});
        results.observed.onboarding_shown = view.show;
        const box = page.locator('.onboarding');
        if (!view.show) {
            await sleep(1000);
            check((await box.count()) === 0, 'the dismissed checklist is on the page');
            return;
        }
        await box.waitFor();
        const steps = await box
            .locator('.onboarding-step')
            .evaluateAll(els => els.map(el => el.getAttribute('data-step')));
        results.observed.onboarding_steps = steps;
        check(
            steps.join() === 'create_table,view_api_key,copy_command,call_api',
            `checklist steps are ${steps}`
        );
        const key_step = box.locator('.onboarding-step[data-step="view_api_key"]');
        if (view.first_call) {
            const cmd = await box.locator('.onboarding-command').textContent();
            check(
                cmd.includes(view.first_call.key_placeholder),
                "the checklist's command has no key placeholder before a key is made"
            );
        }
        await key_step.getByRole('button', { name: 'Make a read-only key' }).click();
        const key_code = key_step.locator('.onboarding-key code');
        await key_code.waitFor();
        const key = (await key_code.textContent()).trim();
        check(key.length === 32, 'the checklist shows no API key');
        if (view.first_call) {
            const cmd = await box.locator('.onboarding-command').textContent();
            check(cmd.includes(key), "the checklist's command doesn't carry the new key");
        }
        await box.locator('.onboarding-toggle').click();
        await box.locator('.onboarding-steps').waitFor({ state: 'detached' });
    });

    await step('upload_csv', async () => {
        const ws_start = results.ws_events.length;
        await page.locator('.h-tree-controls .title-icon').click();
        await page.locator('.h-tree-menu-popper').getByText('Table from CSV').click();
        const dlg = page.locator('.upload-dialog .el-dialog');
        await dlg.locator('input[type=file]').setInputFiles(csv_path);
        await dlg.locator('.new-name input').fill(TABLE);
        await dlg.getByRole('button', { name: 'Upload' }).click();
        await page.locator('.el-tabs__item', { hasText: TABLE }).waitFor();
        await wait_rows(r => r.length === 3, 'three uploaded rows', 30000);
        results.observed.upload_headers = await headers();
        results.observed.upload_rows = await grid_rows();
        results.observed.upload_ws_events = ws_events_since(ws_start);
        check(
            results.observed.upload_ws_events.includes('WEB_FILE_PROCESS_COMPLETE'),
            `no WEB_FILE_PROCESS_COMPLETE over the websocket (got ${results.observed.upload_ws_events})`
        );
        be_s = await be_session();
        const tables = await find_tables(be_s);
        check(tables.length === 1, `expected 1 "${TABLE}" table, found ${tables.length}`);
        file_id = tables[0].id;
    });

    // The home page on a phone (#510; it replaced #502's resizable pane), signed in as above in
    // an iPhone-sized touch window: no tree | table split, a list with finger-sized rows; a
    // table opens full screen under a back button at its own URL, browser back returns to the
    // list, and loading the table's URL again stays on the table
    await step('phone_drill_down', async () => {
        const phone = await browser.newContext({
            ...devices['iPhone 13'],
            storageState: await context.storageState()
        });
        try {
            const p = await phone.newPage();
            p.setDefaultTimeout(15000);
            await p.goto(APP_URL);
            // The app may reopen the last table: step back to the list if so
            const back = p.locator('.phone-table-bar .phone-back');
            const item = p.locator('.home-page .phone-item-table', { hasText: TABLE }).first();
            await item.or(back).first().waitFor();
            if (await back.isVisible()) await back.click();
            await item.waitFor();
            const split = await p
                .locator('.home-page .left-pane, .home-page .gutter')
                .evaluateAll(els => els.some(el => el.offsetParent !== null));
            const height = (await item.boundingBox()).height;
            await item.click();
            const title = p.locator('.phone-table-bar .phone-title');
            await title.waitFor();
            const table_title = (await title.textContent()).trim();
            const table_url = new URL(p.url());
            // A phone shows the table as cards (#512)
            await p.locator('.h-data-grid .row-card').first().waitFor();
            await p.goBack();
            await item.waitFor();
            const list_url = new URL(p.url());
            await p.goto(table_url.href);
            await title.waitFor();
            const reloaded_title = (await title.textContent()).trim();
            results.observed.phone_drill_down = {
                split,
                height: Math.round(height),
                table_title,
                table_query: table_url.search,
                list_query: list_url.search,
                reloaded_title
            };
            check(!split, 'the tree | table split still shows on a phone');
            check(height >= 44, `a table's row in the phone list is ${height}px high (want 44+)`);
            check(table_title === TABLE, `the open table's bar says "${table_title}"`);
            check(
                table_url.searchParams.get('table') === String(file_id),
                `opening the table didn't put it in the URL (${table_url.search})`
            );
            check(
                !list_url.searchParams.has('table'),
                `back didn't return to the list's URL (${list_url.search})`
            );
            check(
                reloaded_title === TABLE,
                `reloading the table's URL didn't stay on it ("${reloaded_title}")`
            );
        } finally {
            await phone.close();
        }
    });

    // A table as cards on a phone (#512): cards by default (the grid hidden behind them); the
    // Grid | Cards switch changes it, and the choice survives a reload; the search narrows the
    // cards; tapping one opens the row sheet, and Save changes the row (put back after)
    await step('phone_cards', async () => {
        const phone = await browser.newContext({
            ...devices['iPhone 13'],
            storageState: await context.storageState()
        });
        try {
            const p = await phone.newPage();
            p.setDefaultTimeout(15000);
            const table = p.locator('.h-data-grid');
            const cards = table.locator('.row-card');
            const card_titles = () => cards.locator('.row-card-title').allInnerTexts();
            const wait_cards = async (pred, what) => {
                const end = Date.now() + 15000;
                let titles;
                while (Date.now() < end) {
                    titles = (await card_titles().catch(() => [])).map(t => t.trim());
                    if (pred(titles)) return titles;
                    await sleep(250);
                }
                throw new Error(`timed out waiting for ${what}; cards show ${titles}`);
            };
            const grid_shown = () =>
                table.locator('.ag-grid-wrapper:not(.behind-view) .ag-row').first();

            await p.goto(`${APP_URL}?table=${file_id}`);
            const first = await wait_cards(t => t.length === 3, 'three cards');
            const lines = await cards.first().locator('.row-card-line').allInnerTexts();
            const grid_hidden = (await table.locator('.ag-grid-wrapper.behind-view').count()) > 0;

            // Grid, a reload keeps it, then back to cards
            await table.locator('.phone-view-switch .phone-view-grid').click();
            await grid_shown().waitFor();
            await p.reload();
            await grid_shown().waitFor();
            const kept_grid = await table
                .locator('.phone-view-switch .phone-view-grid.current')
                .count();
            await table.locator('.phone-view-switch .phone-view-cards').click();
            await wait_cards(t => t.length === 3, 'the cards again');
            await p.reload();
            await wait_cards(t => t.length === 3, 'cards after a reload');

            // The search narrows the cards: "o" is in bob and carol
            const search = table.locator('.phone-search-input');
            await search.fill('o');
            const searched = await wait_cards(t => t.length === 2, 'two cards matching "o"');
            await search.fill('');
            await wait_cards(t => t.length === 3, 'the search cleared');

            // A card opens the row sheet; Save changes the row, on its card and in the table
            const edit_age = async (from, to) => {
                await cards.filter({ hasText: 'bob' }).first().click();
                const sheet = p.locator('.row-sheet');
                await sheet.locator('.row-sheet-save').waitFor();
                const age = sheet.getByLabel('age', { exact: true });
                check(
                    (await age.inputValue()) === String(from),
                    `the sheet opened with age ${await age.inputValue()} (want ${from})`
                );
                await age.fill(String(to));
                await sheet.locator('.row-sheet-save').click();
                await sheet.locator('.row-sheet-save').waitFor({ state: 'hidden' });
                await cards
                    .filter({ hasText: 'bob' })
                    .filter({ hasText: `age: ${to}` })
                    .first()
                    .waitFor();
                const end = Date.now() + 10000;
                let saved;
                while (Date.now() < end) {
                    saved = await be_table(be_s, file_id);
                    const bob = saved.rows.find(r => r.name === 'bob');
                    if (bob && String(bob.age) === String(to)) return true;
                    await sleep(300);
                }
                return false;
            };
            const saved = await edit_age(41, 42);
            const restored = await edit_age(42, 41);

            results.observed.phone_cards = {
                first,
                lines,
                grid_hidden,
                kept_grid: kept_grid === 1,
                searched,
                saved,
                restored
            };
            check(grid_hidden, 'the grid is not hidden behind the cards');
            check(
                lines.some(l => /^age:\s*\d+/.test(l.trim())),
                `the first card's lines don't show the age (${lines})`
            );
            check(kept_grid === 1, "the Grid choice didn't survive a reload");
            check(
                searched.every(t => t.includes('o')),
                `the search left cards without "o" (${searched})`
            );
            check(saved, 'saving the row sheet from a card did not change the row');
            check(restored, "the row's age was not put back");
        } finally {
            await phone.close();
        }
    });

    // The grid on a phone (#511), on a table of 12 columns and 30 rows made for it (deleted at
    // the end, and by delete_leftover_tables): it scrolls sideways under its first column, in
    // ag-grid's pinned cells (36's .ag-grid-pinned-left-cells, sticky in each row and in the
    // header row), which stay put, and down under its header, which stays in view; tapping a cell opens the row sheet, where Save changes the row and Cancel changes
    // nothing; ⋯ → Add Row opens the sheet empty and Save adds a row
    await step('phone_grid', async () => {
        const cols = ['name', ...Array.from({ length: 11 }, (_, i) => `c${pad(i + 2)}`)];
        const lines = [cols.join(',')];
        for (let r = 1; r <= 30; r++) {
            lines.push([`row${pad(r)}`, ...cols.slice(1).map(c => `${c}_r${pad(r)}`)].join(','));
        }
        const wide_id = await be_upload(be_s, WIDE_TABLE, lines.join('\n') + '\n');
        const phone = await browser.newContext({
            ...devices['iPhone 13'],
            storageState: await context.storageState()
        });
        try {
            const p = await phone.newPage();
            p.setDefaultTimeout(15000);
            const table = p.locator('.h-data-grid');
            const pinned_cell = name =>
                table
                    .locator('.ag-row .ag-grid-pinned-left-cells .ag-cell', { hasText: name })
                    .first();
            const sheet = p.locator('.row-sheet');
            const sheet_closed = () =>
                sheet.locator('.row-sheet-save').waitFor({ state: 'hidden' });
            const wide_rows = async () => (await be_table(be_s, wide_id)).rows;
            // Polls until the backend's rows pass pred
            const wait_be = async (pred, what) => {
                const end = Date.now() + 10000;
                let rows;
                while (Date.now() < end) {
                    rows = await wide_rows();
                    if (pred(rows)) return rows;
                    await sleep(300);
                }
                throw new Error(`timed out waiting for ${what} in the backend`);
            };

            // Cards by default (#512): switch this table to the grid
            await p.goto(`${APP_URL}?table=${wide_id}`);
            await table.locator('.phone-view-switch .phone-view-grid').click();
            await pinned_cell('row01').waitFor();
            const pinned_header = (
                await table
                    .locator(
                        '.ag-header-row .ag-grid-pinned-left-cells .ag-header-cell .grid-header-label'
                    )
                    .allInnerTexts()
            ).map(t => t.trim());
            const row_shown = (
                await table.locator('.ag-header-cell .grid-header-label').allInnerTexts()
            ).some(t => t.trim() === 'Row');

            // Sideways: the first column stays, the other columns (the header row's scrolling
            // cells, always rendered, unlike a cell scrolled out of view) move left under it.
            // ag-grid 36 scrolls both ways in one viewport.
            const box = async l => (await l.boundingBox()) || { x: NaN, y: NaN, height: NaN };
            const center = table.locator('.ag-header-row .ag-grid-scrolling-cells').first();
            const pin_before = await box(pinned_cell('row01'));
            const center_before = await box(center);
            const scroller = table.locator('.ag-grid-viewport').first();
            await scroller.evaluate(el => (el.scrollLeft = 300));
            const end_x = Date.now() + 5000;
            let pin_after = pin_before;
            let center_after = center_before;
            while (Date.now() < end_x) {
                pin_after = await box(pinned_cell('row01'));
                center_after = await box(center);
                if (center_after.x < center_before.x - 100) break;
                await sleep(200);
            }
            const scroll_left = await scroller.evaluate(el => el.scrollLeft);
            await scroller.evaluate(el => (el.scrollLeft = 0));

            // Down: the header stays where it was, in view, and the last row comes into view
            // below it
            const header = table.locator('.ag-header').first();
            const header_before = await box(header);
            const body = scroller;
            await body.evaluate(el => (el.scrollTop = el.scrollHeight));
            await pinned_cell('row30').waitFor();
            await sleep(300);
            const scroll_top = await body.evaluate(el => el.scrollTop);
            const header_after = await box(header);
            const row30 = await box(pinned_cell('row30'));
            const viewport_height = p.viewportSize().height;
            await body.evaluate(el => (el.scrollTop = 0));
            await pinned_cell('row01').waitFor();

            // Tap a cell: the sheet; Save changes the row in the backend
            await pinned_cell('row02').click();
            await sheet.locator('.row-sheet-save').waitFor();
            const opened_with = await sheet.getByLabel('c03', { exact: true }).inputValue();
            await sheet.getByLabel('c03', { exact: true }).fill('ui_smoke_saved');
            await sheet.locator('.row-sheet-save').click();
            await sheet_closed();
            await wait_be(
                rows => rows.some(r => r.name === 'row02' && r.c03 === 'ui_smoke_saved'),
                "row02's saved c03"
            );

            // Cancel changes nothing
            await pinned_cell('row03').click();
            await sheet.locator('.row-sheet-cancel').waitFor();
            await sheet.getByLabel('c03', { exact: true }).fill('ui_smoke_cancelled');
            await sheet.locator('.row-sheet-cancel').click();
            await sheet_closed();
            await sleep(1500);
            const after_cancel = (await wide_rows()).find(r => r.name === 'row03');

            // ⋯ → Add Row: the sheet, empty; Save adds the row
            await table.locator('.more-button .more-menu-button').click();
            await p.locator('.more-menu .more-add-row:visible').click();
            await sheet.locator('.row-sheet-save').waitFor();
            const new_values = await sheet
                .locator('.row-sheet-input')
                .evaluateAll(els => els.map(el => el.value));
            await sheet.getByLabel('name', { exact: true }).fill('row31');
            await sheet.getByLabel('c02', { exact: true }).fill('c02_r31');
            await sheet.locator('.row-sheet-save').click();
            await sheet_closed();
            const added = await wait_be(
                rows => rows.some(r => r.name === 'row31'),
                'the added row31'
            );

            results.observed.phone_grid = {
                pinned_header,
                row_shown,
                scroll_left,
                pinned_moved: Math.round(pin_after.x - pin_before.x),
                center_moved: Math.round(center_after.x - center_before.x),
                scroll_top,
                header_moved: Math.round(header_after.y - header_before.y),
                row30_y: Math.round(row30.y),
                opened_with,
                after_cancel: after_cancel && after_cancel.c03,
                new_values,
                rows_after_add: added.length
            };
            check(
                pinned_header.length === 1 && pinned_header[0] === 'name',
                `the pinned header is ${JSON.stringify(pinned_header)} (want the first column)`
            );
            check(!row_shown, 'the Row column shows on a phone');
            check(scroll_left > 0, "the phone grid didn't scroll sideways");
            check(
                center_after.x < center_before.x - 100,
                `the other columns moved ${center_after.x - center_before.x}px scrolling sideways`
            );
            check(
                Math.abs(pin_after.x - pin_before.x) < 1,
                `the first column moved ${pin_after.x - pin_before.x}px scrolling sideways`
            );
            check(scroll_top > 0, "the phone grid didn't scroll down");
            check(
                Math.abs(header_after.y - header_before.y) < 1 && header_after.y >= 0,
                `the header moved from ${header_before.y} to ${header_after.y} scrolling down`
            );
            check(
                row30.y >= header_after.y + header_after.height && row30.y < viewport_height,
                `the last row isn't in view below the header (at ${row30.y})`
            );
            check(opened_with === 'c03_r02', `the sheet opened with c03 "${opened_with}"`);
            check(
                after_cancel && after_cancel.c03 === 'c03_r03',
                `Cancel changed row03's c03 to "${after_cancel && after_cancel.c03}"`
            );
            check(
                new_values.length === cols.length && new_values.every(v => v === ''),
                `Add Row's sheet wasn't empty (${JSON.stringify(new_values)})`
            );
            check(
                added.length === 31 && added.some(r => r.name === 'row31' && r.c02 === 'c02_r31'),
                'Add Row did not add row31'
            );
        } finally {
            await phone.close();
            await be('POST', '/file-directory/batch_delete', {
                token: be_s.token,
                body: { ids: [wide_id] }
            });
        }
    });

    await step('sort', async () => {
        const age = grid().locator(
            `.ag-header-cell[col-id="${await col_id('age')}"] .grid-header.read`
        );
        await age.click();
        const asc = await wait_rows(r => r[0].name === 'carol', 'ascending age sort');
        await age.click();
        const desc = await wait_rows(r => r[0].name === 'bob', 'descending age sort');
        results.observed.sort_asc = asc.map(r => r.name);
        results.observed.sort_desc = desc.map(r => r.name);
        await age.click(); // third click clears the sort
        await wait_rows(r => r[0].name === 'alice', 'sort cleared');
    });

    await step('filter', async () => {
        // Since ag-grid 33 the floating filter cell has the column's col-id (and .ag-header-cell)
        const input = grid().locator(
            `.ag-floating-filter[col-id="${await col_id('name')}"] .custom-filter-text`
        );
        await input.pressSequentially('o'); // the filter listens for keyup, not input
        const filtered = await wait_rows(r => r.length === 2, 'name contains "o" filter');
        results.observed.filter_contains_o = filtered.map(r => r.name);
        await input.press('Backspace');
        await wait_rows(r => r.length === 3, 'filter cleared');
    });

    await step('cell_edit', async () => {
        const id = await col_id('name');
        const cell = grid().locator(`.ag-row[row-index="0"] .ag-cell[col-id="${id}"]`);
        await cell.dblclick();
        const editor = grid()
            .locator('.ag-cell-inline-editing input, .ag-popup-editor input')
            .first();
        await editor.fill('alice2');
        await editor.press('Enter');
        await wait_rows(r => r[0].name === 'alice2', 'edited cell in grid');
        const end = Date.now() + 10000;
        let saved;
        while (Date.now() < end) {
            saved = await be_table(be_s, file_id);
            if (saved.rows.some(r => r.name === 'alice2')) break;
            await sleep(300);
        }
        check(
            saved.rows.some(r => r.name === 'alice2'),
            'cell edit was not saved to the backend'
        );
        results.observed.cell_edit_saved = true;
    });

    await step('add_column', async () => {
        await grid().getByRole('button', { name: 'Edit Columns' }).click();
        const inputs = grid().locator('.ag-header-row .grid-header.edit .grid-header-input input');
        await inputs.first().waitFor();
        const before = await inputs.count();
        await grid().getByRole('button', { name: 'Add Column' }).click();
        await inputs.nth(before).waitFor(); // the new column is fetched from the backend first
        const input = inputs.nth(before);
        check((await input.inputValue()) === '', 'the new column header is not empty');
        await input.fill('');
        await input.pressSequentially('city'); // the header listens for keyup, not input
        await grid().locator('.commit-controls .blue').click();
        await wait_idle();
        await page.waitForFunction(() => !document.querySelector('.h-data-grid.edit-column-mode'));
        const end = Date.now() + 10000;
        while (Date.now() < end && !(await headers()).includes('city')) await sleep(250);
        results.observed.add_column_headers = await headers();
        check(results.observed.add_column_headers.includes('city'), 'new column "city" not shown');
        const saved = await be_table(be_s, file_id);
        check(
            saved.columns.some(c => c.name === 'city'),
            'new column "city" not saved'
        );
    });

    await step('remove_column', async () => {
        await grid().getByRole('button', { name: 'Edit Columns' }).click();
        await (await edit_header('joined')).locator('.grid-header__delete').click();
        await grid().locator('.commit-controls .blue').click();
        const confirm = page.locator('.confirm-dialog .el-dialog');
        if (await confirm.isVisible().catch(() => false)) {
            await confirm.getByRole('button', { name: 'Confirm' }).click();
        }
        await wait_idle();
        const end = Date.now() + 15000;
        while (Date.now() < end && (await headers()).includes('joined')) await sleep(250);
        results.observed.remove_column_headers = await headers();
        check(!results.observed.remove_column_headers.includes('joined'), '"joined" still shown');
        const saved = await be_table(be_s, file_id);
        check(!saved.columns.some(c => c.name === 'joined'), '"joined" still saved');
    });

    await step('websocket_type_change', async () => {
        // Changing a column type (with an index) runs as a background job. The grid locks,
        // and it only reloads when WEB_FILE_PROCESS_COMPLETE arrives over the websocket.
        const ws_start = results.ws_events.length;
        await grid().getByRole('button', { name: 'Edit Columns' }).click();
        const age_header = await edit_header('age');
        await age_header.locator('.active-column-type').click();
        await page.locator('.grid-header-type__menu:visible .menu__item.number').click();
        await age_header.locator('.grid-header-index').click();
        await grid().locator('.commit-controls .blue').click();
        const end = Date.now() + 30000;
        while (Date.now() < end && !ws_events_since(ws_start).includes('WEB_FILE_PROCESS_COMPLETE'))
            await sleep(250);
        results.observed.type_change_ws_events = ws_events_since(ws_start);
        check(
            results.observed.type_change_ws_events.includes('WEB_FILE_PROCESS_COMPLETE'),
            `no WEB_FILE_PROCESS_COMPLETE (got ${results.observed.type_change_ws_events})`
        );
        await wait_idle();
        const saved = await be_table(be_s, file_id);
        const age = saved.columns.find(c => c.name === 'age');
        check(age && age.type === 'number' && age.indexed, `age column is ${JSON.stringify(age)}`);
        results.observed.type_change_rows = await grid_rows();
        results.observed.type_change_header_type = (
            await grid()
                .locator(`.ag-header-cell[col-id="${await col_id('age')}"] .grid-header-type`)
                .getAttribute('class')
        )
            .split(' ')
            .filter(c => c !== 'grid-header-type');
    });

    // The table's own API docs (#139): its endpoints, snippets with its name, and "Try it" on
    // Get, which sends a real (read-only) request with a key: the checklist's, or (when this
    // account dismissed the checklist) one made here and pasted in, as a person would (#138)
    await step('table_api_docs', async () => {
        await click_top_bar('api');
        const dialog = page.locator('.container-dialog .api-dialog');
        const tabs = dialog.locator('.api-dialog-tab');
        await tabs.first().waitFor();
        const try_key = dialog.locator('.try-key');
        if (!(await try_key.inputValue())) {
            const made = await be('POST', '/api-key', {
                token: be_s.token,
                body: { name: 'ui-smoke docs', access: 'read' }
            });
            check(made && made.secret, `couldn't make a key: ${JSON.stringify(made)}`);
            await try_key.fill(made.secret);
        }
        results.observed.api_docs_tabs = await tabs.allInnerTexts();
        check(results.observed.api_docs_tabs.length === 7, 'the API dialog has no 7 endpoint tabs');
        const snippet = await dialog.locator('.api-dialog-snippet pre').innerText();
        check(snippet.includes(`table=${TABLE}`), `the curl snippet doesn't name ${TABLE}`);
        await dialog.getByRole('button', { name: 'Send request' }).click();
        const status = dialog.locator('.try-response .try-status');
        await status.waitFor();
        results.observed.api_docs_try_status = (await status.innerText()).trim();
        check(
            results.observed.api_docs_try_status === '200',
            `Try it on Get answered ${results.observed.api_docs_try_status}`
        );
        const body = JSON.parse(await dialog.locator('.try-response pre').innerText());
        check(body.count === 3, `Try it on Get returned count ${body.count}`);
        // Query rows (#141) is read-only too, and answers rows and a cursor
        await tabs.filter({ hasText: 'Query rows' }).click();
        await dialog.getByRole('button', { name: 'Send request' }).click();
        await status.waitFor();
        results.observed.api_docs_query_status = (await status.innerText()).trim();
        check(
            results.observed.api_docs_query_status === '200',
            `Try it on Query answered ${results.observed.api_docs_query_status}`
        );
        const query_body = JSON.parse(await dialog.locator('.try-response pre').innerText());
        check(
            Array.isArray(query_body.data) && 'next_cursor' in query_body,
            'Try it on Query returned no data and next_cursor'
        );
        // Writes are off by default
        await tabs.filter({ hasText: 'Delete rows' }).click();
        check(
            await dialog.getByRole('button', { name: 'Send request' }).isDisabled(),
            'Try it on Delete is enabled without "Allow requests that change data"'
        );
        await page.locator('.container-dialog .el-dialog__headerbtn').click();
        await dialog.waitFor({ state: 'detached' });
    });

    // History (#217): the More menu opens the table's audit log, with the table's creation and
    // the column changes above, made by this user
    await step('table_history', async () => {
        await grid().locator('.more-button button').click();
        await page.locator('.more-menu .more-history').click();
        const dialog = page.locator('.container-dialog .audit-log');
        await dialog.locator('.audit-log-entry').first().waitFor();
        const summaries = await dialog.locator('.audit-log-summary').allInnerTexts();
        results.observed.history_entries = summaries.length;
        check(
            summaries.some(s => /Created table/.test(s)),
            `the history has no "Created table": ${JSON.stringify(summaries.slice(0, 5))}`
        );
        const actor = (await dialog.locator('.audit-log-actor').first().innerText()).trim();
        check(actor.toLowerCase() === EMAIL.toLowerCase(), `the newest change is by "${actor}"`);
        await page.locator('.container-dialog .el-dialog__headerbtn').click();
        await dialog.waitFor({ state: 'detached' });
    });

    // Live changes (#458): rows written through /api/v1 with a key show in the open grid,
    // flashed, with no click; the row is deleted again, so the table keeps its 3 rows
    await step('live_api_rows', async () => {
        const made = await be('POST', '/api-key', {
            token: be_s.token,
            body: { name: 'ui-smoke live', access: 'read_write', table_ids: [file_id] }
        });
        check(made && made.secret, `couldn't make a key: ${JSON.stringify(made)}`);
        const api = async (method, call, body) => {
            const res = await fetch(`${API_URL}/v1/${call}?table=${TABLE}`, {
                method,
                headers: {
                    Authorization: `Bearer ${made.secret}`,
                    'Content-Type': 'application/json'
                },
                body: body === undefined ? undefined : JSON.stringify(body)
            });
            check(res.ok, `/api/v1/${call} -> ${res.status} ${await res.text()}`);
        };
        try {
            const flashed = grid()
                .locator('.ag-row.live-changed')
                .first()
                .waitFor({ timeout: 10000 })
                .then(
                    () => true,
                    () => false
                );
            await api('POST', 'create', [{ name: 'live_dave', age: 52 }]);
            await wait_rows(r => r.some(x => x.name === 'live_dave'), 'the API row in the grid');
            results.observed.live_row_flashed = await flashed;
            check(results.observed.live_row_flashed, "the API's row wasn't highlighted");

            const res = await fetch(`${API_URL}/v1/get?table=${TABLE}&skip=0&limit=50`, {
                headers: { Authorization: `Bearer ${made.secret}` }
            });
            const data = await res.json();
            const row = (Array.isArray(data) ? data : data.data).find(r => r.name === 'live_dave');
            check(row && row._id, "the API's row isn't in /api/v1/get");
            await api('PUT', 'update', [{ _id: row._id, name: 'live_dave2' }]);
            await wait_rows(
                r => r.some(x => x.name === 'live_dave2'),
                'the API update in the grid'
            );
            await api('POST', 'delete', [row._id]);
            await wait_rows(
                r => r.length === 3 && !r.some(x => /^live_dave/.test(x.name)),
                'the API delete in the grid'
            );
            results.observed.live_rows = await grid_rows();
        } finally {
            await be('DELETE', `/api-key/${made.key.id}`, { token: be_s.token }).catch(() => {});
        }
    });

    // Webhooks (#140): a private URL is refused; one added for this table shows its secret,
    // sends a test event (it appears in its delivery log), is disabled and then deleted. Its URL
    // is on example.com, so only that the test event was queued and logged is checked, not
    // that example.com accepted it. Deleting the table would remove it too.
    await step('table_webhooks', async () => {
        await click_top_bar('webhooks');
        const dialog = page.locator('.container-dialog .webhooks-dialog');
        await dialog.locator('.webhooks-add').waitFor();
        await dialog
            .locator('.webhooks-status', { hasText: 'Loading' })
            .waitFor({ state: 'detached' });
        check((await dialog.locator('.webhook').count()) === 0, 'the table already has webhooks');
        // The intro names the table as the title does, without the file's `.g` (#189)
        const intro_name = (await dialog.locator('.webhooks-intro b').first().innerText()).trim();
        check(intro_name === TABLE, `the webhooks intro names the table "${intro_name}"`);
        const url_input = dialog.locator('.webhooks-url');
        const add = dialog.getByRole('button', { name: 'Add webhook' });
        await url_input.fill('http://127.0.0.1/hook');
        await add.click();
        const error = dialog.locator('.webhooks-status.error');
        await error.waitFor();
        results.observed.webhook_private_error = (await error.innerText()).trim();
        check(
            /private or internal/.test(results.observed.webhook_private_error),
            `a loopback webhook URL showed "${results.observed.webhook_private_error}"`
        );
        check((await dialog.locator('.webhook').count()) === 0, 'a loopback webhook was added');

        await url_input.fill('https://example.com/invokedb-ui-smoke');
        await add.click();
        const hook = dialog.locator('.webhook');
        await hook.waitFor();
        check(
            /^whsec_/.test(await hook.locator('.webhook-secret input').inputValue()),
            "the new webhook doesn't show its secret"
        );
        const listed = await be('GET', `/webhook?table=${file_id}`, { token: be_s.token });
        const saved = (listed.webhooks || []).filter(h => h.file_id === file_id);
        check(
            saved.length === 1 && saved[0].enabled && saved[0].events.length === 3,
            `the backend has ${JSON.stringify(saved)}`
        );
        results.observed.webhook_events = saved[0] && saved[0].events;

        await hook.getByRole('button', { name: 'Send test event', exact: true }).click();
        const delivery = hook.locator('.webhook-delivery');
        await delivery.first().waitFor();
        results.observed.webhook_test_event = (
            await delivery.first().locator('code').innerText()
        ).trim();
        check(
            results.observed.webhook_test_event === 'ping',
            `the delivery log shows "${results.observed.webhook_test_event}"`
        );

        await hook.getByRole('button', { name: 'Disable', exact: true }).click();
        await hook.getByRole('button', { name: 'Enable', exact: true }).waitFor();
        const off = await be('GET', `/webhook?table=${file_id}`, { token: be_s.token });
        check(
            (off.webhooks || []).some(h => h.id === saved[0].id && h.enabled === false),
            'Disable did not disable the webhook'
        );

        await hook.getByRole('button', { name: 'Delete', exact: true }).click();
        await page
            .locator('.confirm-dialog .el-dialog')
            .getByRole('button', { name: 'Confirm' })
            .click();
        await hook.waitFor({ state: 'detached' });
        const gone = await be('GET', `/webhook?table=${file_id}`, { token: be_s.token });
        check(
            !(gone.webhooks || []).some(h => h.id === saved[0].id),
            'the deleted webhook is still in the backend'
        );
        await page.locator('.container-dialog .el-dialog__headerbtn').click();
        await dialog.waitFor({ state: 'detached' });
    });

    // Ask your data (#149). The Ask button shows only when the backend has AI set up. On the
    // smoke stack (smoke-env.sh points ANTHROPIC_BASE_URL at 127.0.0.1:8197) a stub of the
    // Anthropic API answers, so a question is asked and its answer, rows and curl are checked.
    // Anywhere else (production) the dialog is only opened, so no real model is called.
    await step('ask_your_data', async () => {
        const status = await be('GET', '/ai/status', { token: be_s.token });
        results.observed.ai_available = !!status.available;
        if (!status.available) {
            const shown =
                (await grid().locator('.ask-data-button').count()) +
                (await page.locator('.more-menu .more-ask').count());
            check(shown === 0, 'the Ask button shows without AI set up');
            return;
        }
        await click_top_bar('ask');
        const dialog = page.locator('.container-dialog .ask-dialog');
        await dialog.locator('.ask-usage').waitFor();
        if (ai_stub) {
            await dialog.locator('.ask-question').fill('How many people are there?');
            await dialog.getByRole('button', { name: 'Ask', exact: true }).click();
            const answer = dialog.locator('.ask-answer');
            await answer.waitFor();
            const text = (await answer.innerText()).trim();
            const rows = await dialog.locator('.ask-rows tbody tr').count();
            const curl = await dialog.locator('.ask-call').innerText();
            results.observed.ai_answer = text;
            check(text === `Stub: ${rows} rows match`, `the answer is "${text}" with ${rows} rows`);
            check(rows > 0, 'the Ask dialog shows no rows');
            check(
                curl.includes(`/v1/query?table=${TABLE}`) && curl.includes('Authorization'),
                `the API call shown is ${curl}`
            );
            check(
                (await dialog.locator('.ask-usage').innerText()).includes('questions used'),
                "the Ask dialog doesn't show the usage"
            );

            // Editing rows (#204): the stub upper-cases every name. The preview shows each
            // changed row before and after and changes nothing; Apply writes it, Undo puts
            // the names back.
            const before = await be_table(be_s, file_id);
            const to_change = before.rows.filter(
                r => typeof r.name === 'string' && r.name !== r.name.toUpperCase()
            );
            await dialog.locator('.ask-question').fill('change the names to upper case');
            await dialog.getByRole('button', { name: 'Ask', exact: true }).click();
            const edit_rows = dialog.locator('.ask-edit-row');
            await dialog.locator('.ask-apply-edit').waitFor();
            const shown = await edit_rows.count();
            const first = to_change[0] ? await edit_rows.first().innerText() : '';
            results.observed.ai_edit_preview = { shown, first };
            check(shown === to_change.length, `the edit preview shows ${shown} rows`);
            check(
                !to_change[0] ||
                    (first.includes(to_change[0].name) &&
                        first.includes(to_change[0].name.toUpperCase())),
                `the edit preview's first row is "${first}"`
            );
            const previewed = await be_table(be_s, file_id);
            check(
                JSON.stringify(previewed.rows) === JSON.stringify(before.rows),
                'the edit preview changed the table'
            );
            await dialog.locator('.ask-apply-edit').click();
            await dialog.locator('.ask-undo-edit').waitFor();
            const applied = await be_table(be_s, file_id);
            check(
                applied.rows.every(
                    (r, i) =>
                        r.name ===
                        (typeof before.rows[i].name === 'string'
                            ? before.rows[i].name.toUpperCase()
                            : before.rows[i].name)
                ),
                `after Apply the names are ${applied.rows.map(r => r.name).join(', ')}`
            );
            await dialog.locator('.ask-undo-edit').click();
            await dialog.locator('.ask-undo-edit').waitFor({ state: 'detached' });
            const undone = await be_table(be_s, file_id);
            check(
                JSON.stringify(undone.rows) === JSON.stringify(before.rows),
                `after Undo the names are ${undone.rows.map(r => r.name).join(', ')}`
            );

            // Clean up (#206): the stub calls the last two rows near-duplicates. The scan
            // changes nothing; ticking the row and Apply deletes it, Undo puts it back.
            const sorted = t => t.rows.map(r => JSON.stringify(r)).sort();
            await dialog.getByRole('button', { name: 'Clean up', exact: true }).click();
            const dup_row = dialog.locator('.cleanup-delete-row');
            await dup_row.first().waitFor({ timeout: 30000 });
            check(
                (await dup_row.count()) === 1,
                `the cleanup lists ${await dup_row.count()} rows to delete`
            );
            const scanned = await be_table(be_s, file_id);
            check(
                JSON.stringify(scanned.rows) === JSON.stringify(before.rows),
                'the cleanup scan changed the table'
            );
            await dup_row.first().locator('.cleanup-delete').click();
            await dialog.locator('.cleanup-apply').click();
            await dialog.locator('.cleanup-undo').waitFor();
            const cleaned = await be_table(be_s, file_id);
            check(
                cleaned.rows.length === before.rows.length - 1,
                `after the cleanup the table has ${cleaned.rows.length} rows`
            );
            await dialog.locator('.cleanup-undo').click();
            await dialog.locator('.cleanup-undo').waitFor({ state: 'detached' });
            const restored = await be_table(be_s, file_id);
            check(
                JSON.stringify(sorted(restored)) === JSON.stringify(sorted(before)),
                `after undoing the cleanup the rows are ${JSON.stringify(restored.rows)}`
            );
        }
        await page.locator('.container-dialog .el-dialog__headerbtn').click();
        await dialog.waitFor({ state: 'detached' });
    });

    // API keys (#138): go to the Account page through the Docs' API keys topic (the header's
    // Docs, then the topic's link to the Account page, a router link, not the nav): only the
    // account menu is highlighted in the header afterwards, not Docs as well (#189, #412). The
    // header is the same one on the Docs page (the site) and in the app. Then make a read-only key limited to the table with its own rate limit, read it
    // (shown once), call /api/v1 with it (a read works, a write is refused), see it listed by its
    // prefix only with its limit, see its two requests under it (#216), revoke it and
    // see it refused; then revoke the other keys this run made.
    await step('api_key_and_external_api', async () => {
        // The app is kept alive while the Docs are open (#418): what's open now is open again
        // when the header's Database brings the app back at the end of this step
        results.observed.app_before_docs = await app_state();
        check(
            results.observed.app_before_docs.tabs.some(t => t.includes(TABLE)),
            `before the Docs the open tabs are ${JSON.stringify(results.observed.app_before_docs.tabs)}`
        );
        await page.locator('.layout .top-header .nav-docs').click();
        await page.waitForURL(u => u.pathname === '/docs', { timeout: 15000 });
        // The page's code is loaded lazily, after the URL has changed: wait for the header.
        // Signed in, the site's shell no longer waits for authorize (#418).
        await page.locator('.site-header .top-header').waitFor({ timeout: 15000 });
        // With the app's shell kept alive, the site's CSS applies here, not the app's
        results.observed.docs_css = await css_state();
        check_css(results.observed.docs_css, 'the Docs', 'site-area', SITE_PRIMARY, SITE_CSS);
        // Signed in, the header has Database, Docs and Agents, and the account menu
        results.observed.header_signed_in = (
            await page.locator('.top-header .top-header-nav a').allInnerTexts()
        ).map(t => t.trim());
        check(
            JSON.stringify(results.observed.header_signed_in) ===
                JSON.stringify(['Database', 'Docs', 'Agents']) &&
                (await page.locator('.top-header .account-menu-button').count()) === 1,
            `the signed-in header has ${JSON.stringify(results.observed.header_signed_in)}`
        );
        await page.locator('.help-page .help-nav a', { hasText: 'API keys' }).click();
        await page
            .locator('.help-page .help-body a', { hasText: 'Account page, in API keys' })
            .click();
        const form = page.locator('.api-key-form');
        await form.locator('.api-key-new-button').waitFor();
        // Account is in the account menu at the top right, not the nav: no nav item stays
        // highlighted (#189) and the account menu's button is
        results.observed.nav_active_after_docs_link = (
            await page.locator('.layout .top-header .top-header-link.active').allInnerTexts()
        ).map(t => t.trim());
        check(
            results.observed.nav_active_after_docs_link.length === 0 &&
                (await page.locator('.layout .account-menu-button.active').count()) === 1,
            `after the docs' account link the nav highlights ${JSON.stringify(results.observed.nav_active_after_docs_link)}`
        );
        // The page shows one section at a time (#342): the docs' link opens API keys
        const account_nav = page.locator('.account-page .account-nav');
        check(
            new URL(page.url()).searchParams.get('section') === 'api-keys' &&
                (await account_nav.locator('.account-nav-item.active').innerText()).trim() ===
                    'API keys' &&
                (await page.locator('.account-page .subscription-form').count()) === 0,
            `the docs' account link opened ${page.url()}, not only the API keys section`
        );
        await form.locator('.api-key-new-button').click();
        await form.locator('.api-key-name input').fill('ui-smoke');
        await form.locator('.api-key-scope').getByText('Only these').click();
        await form.locator('.api-key-tables').click();
        await page.locator('.el-select-dropdown__item:visible', { hasText: TABLE }).click();
        await form.locator('.api-key-name input').click();
        // Its own rate limit (#216): the default 5 a second, bursts of 10
        await form.locator('.api-key-limit').getByText('Its own limit too').click();
        await form.locator('.api-key-limit-fields').waitFor();
        await form.locator('.api-key-save').click();
        const secret = form.locator('.api-key-secret');
        await secret.waitFor();
        const key = await secret.inputValue();
        check(key.length === 32, 'the new API key is not shown');
        // Find the row by the key's prefix and its exact name: "ui-smoke docs" (made in
        // table_api_docs) and revoked keys from earlier runs contain "ui-smoke" too
        const item = form
            .locator('.api-key-item', { hasText: key.slice(0, 6) })
            .filter({ has: page.locator('.api-key-item-name', { hasText: /^ui-smoke$/ }) });
        await item.waitFor();
        const item_text = await item.innerText();
        check(
            item_text.includes(key.slice(0, 6)) && !item_text.includes(key),
            `the key is listed as ${item_text}`
        );
        check(item_text.includes(TABLE), `the key's tables are listed as ${item_text}`);

        const res = await fetch(`${API_URL}/v1/get?table=${TABLE}&skip=0&limit=10`, {
            headers: { Authorization: `Bearer ${key}` }
        });
        check(res.ok, `/api/v1/get with the page's key -> ${res.status}`);
        const data = await res.json();
        const rows = Array.isArray(data) ? data : data.data;
        results.observed.external_api_rows = rows.map(r => {
            const { _id, ...rest } = r;
            return rest;
        });
        check(rows.length === 3, `/api/v1/get returned ${rows.length} rows`);
        const write = await fetch(`${API_URL}/v1/create?table=${TABLE}`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
            body: JSON.stringify([{ name: 'refused' }])
        });
        check(write.status === 403, `/api/v1/create with a read-only key -> ${write.status}`);
        check(
            (await item.locator('.api-key-item-limit').innerText()).includes('5/s'),
            `the key's limit is listed as ${await item.locator('.api-key-item-limit').innerText()}`
        );

        // The key's last requests (#216), under its row: the read and the refused write, with
        // no query strings
        await page.waitForTimeout(500);
        await item.locator('.api-key-requests-toggle').click();
        const requests = form.locator('.api-key-requests-row .api-key-request');
        await requests.first().waitFor();
        const requests_text = await form.locator('.api-key-requests-row').innerText();
        check(
            (await requests.count()) === 2 &&
                requests_text.includes('/api/v1/create') &&
                requests_text.includes('403') &&
                !requests_text.includes(TABLE),
            `the key's requests are listed as ${requests_text}`
        );
        await item.locator('.api-key-requests-toggle').click();

        await form.getByRole('button', { name: "I've saved it" }).click();
        await secret.waitFor({ state: 'detached' });
        await item.locator('.api-key-revoke').click();
        await page
            .locator('.confirm-dialog .el-dialog')
            .getByRole('button', { name: 'Confirm' })
            .click();
        await form.locator('.api-key-item.revoked', { hasText: key.slice(0, 6) }).waitFor();
        const after = await fetch(`${API_URL}/v1/get?table=${TABLE}&skip=0&limit=1`, {
            headers: { Authorization: `Bearer ${key}` }
        });
        check(after.status === 401, `/api/v1/get with the revoked key -> ${after.status}`);

        // The checklist's key and any made for "Try it"
        const { keys } = await be('GET', '/api-key', { token: be_s.token });
        for (const k of keys || []) {
            if (initial_key_ids && !initial_key_ids.has(k.id) && !k.revoked_datetime) {
                await be('DELETE', `/api-key/${k.id}`, { token: be_s.token });
            }
        }
        // Data export (#215), in the Data section. Only looked at: an export counts against the
        // account's few a day, and this test also runs against production.
        await account_nav.locator('.account-nav-data').click();
        const export_button = page.locator('.data-export-form .data-export-request');
        await export_button.waitFor();
        check(
            new URL(page.url()).searchParams.get('section') === 'data' &&
                (await page.locator('.account-page .api-key-form').count()) === 0,
            `the Data section is at ${page.url()} or shows the API keys too`
        );
        check(
            /^(Export my data|Export again)$/.test((await export_button.innerText()).trim()),
            `the export button says ${await export_button.innerText()}`
        );
        // Two-factor sign-in (#214), in the Security section: the card loads, and "Turn on" shows
        // a QR code drawn by the backend (a data URI) and the key; cancelled, so login is
        // unchanged. Skipped where the server has no HORIZON_TOTP_KEY (the card then says so).
        await account_nav.locator('.account-nav-security').click();
        const tf = page.locator('.two-factor-form');
        await tf.locator('.two-factor-intro').first().waitFor();
        if (await tf.locator('.two-factor-setup-button').count()) {
            await tf.locator('.two-factor-setup-button').click();
            const qr = tf.locator('.two-factor-qr');
            await qr.waitFor();
            const src = (await qr.getAttribute('src')) || '';
            check(
                src.startsWith('data:image/svg+xml;base64,'),
                `two-factor QR src ${src.slice(0, 30)}`
            );
            const secret = (await tf.locator('.two-factor-secret').innerText()).trim();
            check(/^[A-Z2-7]{32}$/.test(secret), 'the two-factor key is not shown');
            await tf.locator('.two-factor-setup').getByRole('button', { name: 'Cancel' }).click();
            await qr.waitFor({ state: 'detached' });
        }
        // The section is in the URL, so the browser's back button returns to Data
        await page.goBack();
        await export_button.waitFor();
        check(
            new URL(page.url()).searchParams.get('section') === 'data',
            `back from Security went to ${page.url()}`
        );
        await page.locator('.layout .top-header .nav-database').click();
        await page.waitForURL(u => u.pathname === '/db', { timeout: 15000 });
        await page.locator('.layout .h-tree').waitFor();
        results.observed.app_css_after_docs = await css_state();
        check_css(
            results.observed.app_css_after_docs,
            'the app after the Docs',
            'app-area',
            APP_PRIMARY,
            APP_CSS
        );
        // App → Docs → Database kept the tabs, the active tab and the tree selection (#418)
        results.observed.app_after_docs = await app_state();
        check(
            JSON.stringify(results.observed.app_after_docs) ===
                JSON.stringify(results.observed.app_before_docs),
            `after the Docs the app has ${JSON.stringify(results.observed.app_after_docs)}, before ${JSON.stringify(results.observed.app_before_docs)}`
        );
    });

    await step('table_from_template', async () => {
        await page.locator('.h-tree-controls .title-icon').click();
        await page.locator('.h-tree-menu-popper').getByText('Table from Template').click();
        const dlg = page.locator('.template-dialog .el-dialog');
        await dlg.locator('.template-item[data-template-id="tasks"]').click();
        await dlg.locator('.new-name input').fill(TEMPLATE_TABLE);
        await dlg.getByRole('button', { name: 'Create' }).click();
        await page.locator('.el-tabs__item', { hasText: TEMPLATE_TABLE }).waitFor();
        await wait_rows(r => r.length === 4, 'four sample rows');
        results.observed.template_headers = await headers();
        const tables = await find_tables(be_s, TEMPLATE_TABLE);
        check(tables.length === 1, `expected 1 "${TEMPLATE_TABLE}" table, found ${tables.length}`);
        const saved = await be_table(be_s, tables[0].id);
        results.observed.template_columns = saved.columns;
        check(
            saved.columns.map(c => `${c.name}:${c.type}`).join() ===
                'Task:string,Owner:string,Priority:string,Status:string,Estimate Hours:number,Due:date',
            `template columns are ${JSON.stringify(saved.columns)}`
        );
        check(
            results.observed.template_headers.join() === saved.columns.map(c => c.name).join(),
            `grid headers are ${results.observed.template_headers}`
        );
    });

    // Saved views (#146), on the tasks table: save the grid's filter and sort as a view, switch
    // to all rows and back (the filter row shows the view's filter), rename it; a kanban view by
    // Status where dragging a card changes the row; a bar chart of rows per Status; then delete
    // the views.
    await step('table_views', async () => {
        const [tasks] = await find_tables(be_s, TEMPLATE_TABLE);
        const views_menu = async item => {
            await grid().locator('.views-menu-button').click();
            const menu = page.locator('.views-menu:visible');
            await menu.waitFor();
            await menu.locator('.el-dropdown-menu__item', { hasText: item }).first().click();
        };
        const dialog = page.locator('.container-dialog .views-dialog');
        const open_dialog = async () => {
            await views_menu('Save or manage views');
            await dialog.locator('.views-new-button').waitFor();
        };
        const close_dialog = async () => {
            await page.locator('.container-dialog .el-dialog__headerbtn').click();
            await dialog.waitFor({ state: 'detached' });
        };
        const current = () => grid().locator('.views-button .views-current').innerText();
        const owner_filter = grid().locator(
            `.ag-floating-filter[col-id="${await col_id('Owner')}"] .custom-filter-text`
        );

        // A grid view: Owner contains "Sam", sorted by Estimate Hours
        await owner_filter.pressSequentially('Sam');
        await wait_rows(r => r.length === 2, 'Owner contains "Sam" filter');
        await grid()
            .locator(
                `.ag-header-cell[col-id="${await col_id('Estimate Hours')}"] .grid-header.read`
            )
            .click();
        await wait_rows(
            r => r[0]['Task'] === 'Fix the signup email typo',
            'ascending Estimate Hours sort'
        );
        await open_dialog();
        check((await dialog.locator('.view-item').count()) === 0, 'the table already has views');
        await dialog.locator('.views-new-button').click();
        await dialog.locator('.view-editor-name').fill('UI smoke Sam');
        await dialog.locator('.view-save-button').click();
        await dialog.waitFor({ state: 'detached' });
        check((await current()) === 'UI smoke Sam', `the current view is "${await current()}"`);
        const listed = await be('GET', `/view?table=${tasks.id}`, { token: be_s.token });
        const saved = (listed.views || [])[0];
        results.observed.view_saved =
            saved && saved.filters.map(f => [f.type, f.value]).concat([[saved.sort?.dir]]);
        check(
            saved &&
                saved.type === 'grid' &&
                saved.filters.length === 1 &&
                saved.filters[0].value === 'Sam' &&
                saved.sort?.dir === 'asc',
            `the saved view is ${JSON.stringify(saved)}`
        );

        // All rows, then the view again: its filter comes back in the filter row
        await views_menu('All rows');
        await wait_rows(r => r.length === 4, 'all rows');
        check((await owner_filter.inputValue()) === '', 'the Owner filter is still set');
        await views_menu('UI smoke Sam');
        await wait_rows(r => r.length === 2, "the view's filter");
        check(
            (await owner_filter.inputValue()) === 'Sam',
            `the Owner filter shows "${await owner_filter.inputValue()}"`
        );

        // Renamed
        await open_dialog();
        const item = dialog.locator('.view-item', { hasText: 'UI smoke Sam' });
        await item.locator('.view-rename-button').click();
        // Renaming swaps the name for an input (whose value isn't text), so `item` no longer
        // matches; only one view is renamed at a time, so find the input in the dialog
        await dialog.locator('.view-rename-input').fill('UI smoke Sam renamed');
        await dialog.locator('.view-rename-save').click();
        await dialog.locator('.view-item-name', { hasText: 'UI smoke Sam renamed' }).waitFor();
        await close_dialog();
        check(
            (await current()) === 'UI smoke Sam renamed',
            `the current view is "${await current()}" after renaming`
        );

        // Kanban by Status, from all rows: drag "Write the launch post" to Done
        await views_menu('All rows');
        await wait_rows(r => r.length === 4, 'all rows');
        await open_dialog();
        await dialog.locator('.views-new-button').click();
        await dialog.locator('.view-editor-name').fill('UI smoke board');
        await dialog.locator('.view-type-kanban').click();
        await dialog.locator('.view-editor-group').selectOption({ label: 'Status' });
        await dialog.locator('.view-save-button').click();
        await dialog.waitFor({ state: 'detached' });
        const column = value => grid().locator(`.kanban-column[data-value="${value}"]`);
        await column('To do').locator('.kanban-card').nth(1).waitFor();
        results.observed.kanban_columns = await grid()
            .locator('.kanban-column-name')
            .allInnerTexts();
        check(
            results.observed.kanban_columns.join() === 'Done,In progress,To do',
            `the board's columns are ${results.observed.kanban_columns}`
        );
        // The board's own drag events (dragstart on the card, dragover and drop on the column,
        // sharing one DataTransfer) rather than a mouse gesture. On production a mouse drag
        // (dragTo, then by hand with several moves) kept turning into a text selection in
        // headless Chromium, so no drag started and the column never got its dragover. The
        // events run the same handlers a real drag does.
        const card = column('In progress').locator('.kanban-card', {
            hasText: 'Write the launch post'
        });
        const data_transfer = await page.evaluateHandle(() => new DataTransfer());
        await card.dispatchEvent('dragstart', { dataTransfer: data_transfer });
        await column('Done').dispatchEvent('dragover', { dataTransfer: data_transfer });
        await grid().locator('.kanban-column.drop-target[data-value="Done"]').waitFor();
        // The drop moves the card (so `card` no longer matches) and clears the drag itself
        await column('Done').dispatchEvent('drop', { dataTransfer: data_transfer });
        await data_transfer.dispose();
        await column('Done')
            .locator('.kanban-card', { hasText: 'Write the launch post' })
            .waitFor();
        const end = Date.now() + 10000;
        let moved;
        while (Date.now() < end) {
            const rows = (await be_table(be_s, tasks.id)).rows;
            moved = rows.find(r => r.Task === 'Write the launch post');
            if (moved && moved.Status === 'Done') break;
            await sleep(250);
        }
        check(moved && moved.Status === 'Done', `the moved row is ${JSON.stringify(moved)}`);

        // A bar chart of rows per Status
        await views_menu('All rows');
        await wait_rows(r => r.length === 4, 'all rows');
        await open_dialog();
        await dialog.locator('.views-new-button').click();
        await dialog.locator('.view-editor-name').fill('UI smoke chart');
        await dialog.locator('.view-type-chart').click();
        await dialog.locator('.view-editor-kind').selectOption('bar');
        await dialog.locator('.view-editor-chart-field').selectOption({ label: 'Status' });
        await dialog.locator('.view-save-button').click();
        await dialog.waitFor({ state: 'detached' });
        await grid().locator('.chart-svg .chart-mark').nth(1).waitFor();
        results.observed.chart_numbers = await grid().locator('.chart-table td').allTextContents();
        check(
            results.observed.chart_numbers.map(t => t.trim()).join() === 'Done,2,To do,2',
            `the chart's numbers are ${results.observed.chart_numbers}`
        );

        // A calendar by Due (#211; 2026-11-20, 2026-12-01, 2026-12-05, 2026-12-08), titled by
        // Task: it opens on this month, and paging to December 2026 shows three of the rows
        await views_menu('All rows');
        await wait_rows(r => r.length === 4, 'all rows');
        await open_dialog();
        await dialog.locator('.views-new-button').click();
        await dialog.locator('.view-editor-name').fill('UI smoke calendar');
        await dialog.locator('.view-type-calendar').click();
        await dialog.locator('.view-editor-date-field').selectOption({ label: 'Due' });
        await dialog.locator('.view-editor-title-field').selectOption({ label: 'Task' });
        await dialog.locator('.view-save-button').click();
        await dialog.waitFor({ state: 'detached' });
        const cal = grid().locator('.calendar-view');
        await cal.locator('.calendar-grid').waitFor();
        check((await cal.locator('.calendar-day').count()) === 42, 'the calendar shows six weeks');
        const cal_title = () => cal.locator('.calendar-title').innerText();
        const now = new Date();
        const months_to_dec = (2026 - now.getUTCFullYear()) * 12 + (11 - now.getUTCMonth());
        for (let i = 0; i < Math.abs(months_to_dec); i++) {
            await cal
                .locator(
                    `.calendar-nav button[title="${months_to_dec < 0 ? 'Previous' : 'Next'} month"]`
                )
                .click();
        }
        await cal.locator('.calendar-title', { hasText: 'December 2026' }).waitFor();
        await cal.locator('.calendar-day[data-date="2026-12-05"] .calendar-event').waitFor();
        const dec_days = await cal
            .locator('.calendar-day:not(.other) .calendar-event')
            .evaluateAll(els => els.map(e => e.closest('[data-date]').dataset.date));
        results.observed.calendar_days = dec_days;
        check(
            dec_days.join() === '2026-12-01,2026-12-05,2026-12-08',
            `December's rows are on ${dec_days} (${await cal_title()})`
        );

        // Deleted: the calendar (shown) too, so the grid comes back
        await open_dialog();
        for (let i = 0; i < 4; i++) {
            await dialog.locator('.view-delete-button').first().click();
            await page
                .locator('.confirm-dialog .el-dialog')
                .getByRole('button', { name: 'Confirm' })
                .click();
            await dialog
                .locator('.view-item')
                .nth(3 - i)
                .waitFor({ state: 'detached' });
        }
        await close_dialog();
        check((await current()) === 'Views', `the current view is "${await current()}"`);
        const after = await be('GET', `/view?table=${tasks.id}`, { token: be_s.token });
        check((after.views || []).length === 0, `views left: ${JSON.stringify(after.views)}`);
    });

    await step('delete_template_table', async () => {
        // Delete it through the UI, like the uploaded table below
        await page
            .locator('.h-tree .tree-wrapper')
            .getByText(TEMPLATE_TABLE, { exact: true })
            .click();
        await page.locator('.h-tree .manage-items.active .remove-items').click();
        await page
            .locator('.confirm-dialog .el-dialog')
            .getByRole('button', { name: 'Confirm' })
            .click();
        await page
            .locator('.el-tabs__item', { hasText: TEMPLATE_TABLE })
            .waitFor({ state: 'detached' });
        check(
            (await find_tables(be_s, TEMPLATE_TABLE)).length === 0,
            'template table still exists in the backend'
        );
    });

    // Table from a URL (#144): the server fetches the CSV; the grid's Sync button opens its source
    await step('table_from_url', async () => {
        await page.locator('.h-tree-controls .title-icon').click();
        await page
            .locator('.h-tree-menu-popper')
            .getByText('Table from URL or Google Sheet')
            .click();
        const dlg = page.locator('.url-import-dialog .el-dialog');
        await dlg.locator('.new-name input').fill(URL_TABLE);
        await dlg.locator('.source-url input').fill(URL_SOURCE);
        await dlg.getByRole('button', { name: 'Import' }).click();
        await page.locator('.el-tabs__item', { hasText: URL_TABLE }).waitFor();
        await wait_rows(
            r => r[0].name === 'Renew car registration',
            'the rows fetched from the URL',
            45000
        );
        const tables = await find_tables(be_s, URL_TABLE);
        check(tables.length === 1, `expected 1 "${URL_TABLE}" table, found ${tables.length}`);
        const saved = await be_table(be_s, tables[0].id);
        results.observed.url_columns = saved.columns.map(c => c.name);
        check(
            results.observed.url_columns.join() === 'name,is_complete,priority,due_date',
            `URL table columns are ${results.observed.url_columns}`
        );
        check(saved.rows.length === 24, `URL table has ${saved.rows.length} rows, not 24`);

        await grid().locator('.url-source-button').click();
        const source_url = await dlg.locator('.source-url input').inputValue();
        check(source_url === URL_SOURCE, `the source dialog shows ${source_url}`);
        await dlg.getByRole('button', { name: 'Cancel' }).click();
        await dlg.waitFor({ state: 'hidden' });

        await page.locator('.h-tree .tree-wrapper').getByText(URL_TABLE, { exact: true }).click();
        await page.locator('.h-tree .manage-items.active .remove-items').click();
        await page
            .locator('.confirm-dialog .el-dialog')
            .getByRole('button', { name: 'Confirm' })
            .click();
        await page.locator('.el-tabs__item', { hasText: URL_TABLE }).waitFor({ state: 'detached' });
        check((await find_tables(be_s, URL_TABLE)).length === 0, 'URL table still exists');
    });

    // A link column (#147): the uploaded table gets a "task" column linking to a tasks table,
    // one cell is filled from the picker and shows the task's name, and its chip opens the
    // tasks table. The tasks table is then deleted through the UI.
    await step('link_column', async () => {
        await page.locator('.h-tree-controls .title-icon').click();
        await page.locator('.h-tree-menu-popper').getByText('Table from Template').click();
        const tpl = page.locator('.template-dialog .el-dialog');
        await tpl.locator('.template-item[data-template-id="tasks"]').click();
        await tpl.locator('.new-name input').fill(LINK_TABLE);
        await tpl.getByRole('button', { name: 'Create' }).click();
        await page.locator('.el-tabs__item', { hasText: LINK_TABLE }).waitFor();
        await wait_rows(r => r.length === 4, 'the tasks table rows');

        // Back to the uploaded table (still open in its tab; a single click on a tree item
        // only highlights it), and add the link column
        await page.locator('.el-tabs__item', { hasText: TABLE }).click();
        await page.locator('.el-tabs__item.is-active', { hasText: TABLE }).waitFor();
        await grid().getByRole('button', { name: 'Edit Columns' }).click();
        const inputs = grid().locator('.ag-header-row .grid-header.edit .grid-header-input input');
        await inputs.first().waitFor();
        const before = await inputs.count();
        await grid().getByRole('button', { name: 'Add Column' }).click();
        await inputs.nth(before).waitFor();
        await inputs.nth(before).pressSequentially('task');
        const header = await edit_header('task');
        await header.locator('.active-column-type').click();
        await page.locator('.grid-header-type__menu:visible .menu__item.link').click();
        const settings = page.locator('.link-dialog');
        await settings.locator('.link-table-select').click();
        await page.locator('.el-select-dropdown__item:visible', { hasText: LINK_TABLE }).click();
        await settings.locator('.link-save').click();
        await settings.waitFor({ state: 'detached' });
        await grid().locator('.commit-controls .blue').click();
        await wait_idle();
        await page.waitForFunction(() => !document.querySelector('.h-data-grid.edit-column-mode'));
        const hend = Date.now() + 10000;
        while (Date.now() < hend && !(await headers()).includes('task')) await sleep(250);
        const link_table = (await find_tables(be_s, LINK_TABLE))[0];
        check(!!link_table, `no "${LINK_TABLE}" table in the backend`);
        let saved = await be_table(be_s, file_id);
        const task_col = saved.columns.find(c => c.name === 'task');
        check(task_col && task_col.type === 'link', `task column is ${JSON.stringify(task_col)}`);

        // Fill one cell from the picker
        const task_id = await col_id('task');
        await grid().locator(`.ag-row[row-index="0"] .ag-cell[col-id="${task_id}"]`).dblclick();
        const picker = page.locator('.link-dialog');
        await picker.locator('.link-row-select').click();
        await picker.locator('.link-row-select input').fill('launch');
        await page.locator('.el-select-dropdown__item:visible', { hasText: LINKED_TASK }).click();
        // A multiple select stays open; a click outside it closes it before Save
        await picker.locator('.link-intro').click();
        await picker.locator('.link-save').click();
        await picker.waitFor({ state: 'detached' });
        results.observed.link_rows = await wait_rows(
            r => r.some(row => row.task === LINKED_TASK),
            'the linked task in the grid'
        );
        saved = await be_table(be_s, file_id);
        const linked = saved.rows.filter(r => Array.isArray(r.task) && r.task.length === 1);
        check(linked.length === 1, `rows with a link: ${JSON.stringify(saved.rows)}`);

        // Its chip opens the linked table
        await grid().locator('.link-chip', { hasText: LINKED_TASK }).first().click();
        await page.locator('.el-tabs__item.is-active', { hasText: LINK_TABLE }).waitFor();

        // The schema diagram (#208) draws both tables and the link; clicking a card opens it
        await page.locator('.h-tree .schema-diagram-button').click();
        const diagram = page.locator('.container-dialog .schema-diagram');
        const table_card = diagram.locator(`.schema-table[data-table-id="${file_id}"]`);
        await table_card.waitFor();
        await diagram.locator(`.schema-table[data-table-id="${link_table.id}"]`).waitFor();
        check(
            (await diagram.locator('.schema-edge:not(.suggested)').count()) >= 1,
            'no link arrow in the schema diagram'
        );
        await table_card.click();
        await diagram.waitFor({ state: 'detached' });
        await page.locator('.el-tabs__item.is-active', { hasText: TABLE }).waitFor();

        await page.locator('.h-tree .tree-wrapper').getByText(LINK_TABLE, { exact: true }).click();
        await page.locator('.h-tree .manage-items.active .remove-items').click();
        await page
            .locator('.confirm-dialog .el-dialog')
            .getByRole('button', { name: 'Confirm' })
            .click();
        await page
            .locator('.el-tabs__item', { hasText: LINK_TABLE })
            .waitFor({ state: 'detached' });
        check((await find_tables(be_s, LINK_TABLE)).length === 0, 'link table still exists');
    });

    // AI rows and tables (#148), only against the Anthropic stub, so a run against production
    // never calls (and pays for) the real model. Asking Ask AI for rows (#234) shows them in the
    // dialog, "Add to table" puts them in the grid as new rows and Save adds them; a table from a
    // description is previewed in its dialog and created with its columns and rows.
    if (!ai_stub) {
        results.steps.ai_rows_and_table = 'skipped';
        console.log('skip ai_rows_and_table (no Anthropic stub: not the smoke stack)');
    } else {
        await step('ai_rows_and_table', async () => {
            await page.locator('.h-tree .tree-wrapper').getByText(TABLE, { exact: true }).click();
            await page.locator('.el-tabs__item.is-active', { hasText: TABLE }).waitFor();
            await click_top_bar('ask');
            const gen = page.locator('.container-dialog .ask-dialog');
            await gen.locator('.ask-question').fill('add two more people');
            await gen.getByRole('button', { name: 'Ask', exact: true }).click();
            await gen.locator('.ask-proposed-row').nth(1).waitFor({ timeout: 30000 });
            check(
                (await gen.locator('.ask-proposed-row').count()) === 2,
                "Ask AI doesn't show the 2 proposed rows"
            );
            await gen.locator('.ask-add-rows').click();
            await gen.waitFor({ state: 'detached', timeout: 10000 });
            // The stub's text values are "<column> <n>"
            await wait_rows(r => r.some(row => row.name === 'name 2'), 'the generated rows');
            let saved = await be_table(be_s, file_id);
            check(!saved.rows.some(r => r.name === 'name 1'), 'generated rows saved before Save');
            await grid().locator('.commit-controls .blue').click();
            const end = Date.now() + 10000;
            while (Date.now() < end && !saved.rows.some(r => r.name === 'name 2')) {
                await sleep(250);
                saved = await be_table(be_s, file_id);
            }
            const made = saved.rows.filter(r => /^name [12]$/.test(r.name));
            results.observed.ai_rows = made;
            check(made.length === 2, `generated rows saved: ${JSON.stringify(saved.rows)}`);
            const types = Object.fromEntries(saved.columns.map(c => [c.name, c.type]));
            check(
                made.every(r =>
                    Object.entries(r).every(
                        ([k, v]) => v == null || types[k] !== 'number' || typeof v === 'number'
                    )
                ),
                `generated rows don't fit the column types: ${JSON.stringify(made)}`
            );

            // Pasted text (#207): the paste box turns lines into rows to review, saving nothing
            await click_top_bar('ask');
            const paste = page.locator('.container-dialog .ask-dialog');
            await paste.locator('.ask-paste-toggle').click();
            await paste.locator('.ask-paste-text').fill('Pasted One\nPasted Two');
            await paste.locator('.ask-paste-extract').click();
            await paste.locator('.ask-proposed-row').nth(1).waitFor({ timeout: 30000 });
            check(
                (await paste.locator('.ask-proposed-row').count()) === 2,
                "Paste text doesn't show the 2 rows"
            );
            await page.locator('.container-dialog .el-dialog__headerbtn').click();
            await paste.waitFor({ state: 'detached', timeout: 10000 });
            check(
                !(await be_table(be_s, file_id)).rows.some(r => /^Pasted /.test(r.name)),
                'pasted rows saved without Save'
            );

            await page.locator('.h-tree-controls .title-icon').click();
            await page
                .locator('.h-tree-menu-popper')
                .getByText('Table from a Description (AI)')
                .click();
            const dlg = page.locator('.container-dialog .ai-table-dialog');
            await dlg.locator('.ai-description').fill('a CRM for a dog groomer');
            await dlg.locator('.ai-count').fill('2');
            await dlg.locator('.ai-generate').click();
            await dlg.locator('.ai-table-name').waitFor({ timeout: 30000 });
            check(
                (await dlg.locator('.ai-preview-row').count()) === 2,
                "the preview doesn't show 2 rows"
            );
            await dlg.locator('.ai-table-name').fill(AI_TABLE);
            await dlg.locator('.ai-create').click();
            await page.locator('.el-tabs__item', { hasText: AI_TABLE }).waitFor();
            await wait_rows(r => r.length === 2, 'the new table rows');
            const [table] = await find_tables(be_s, AI_TABLE);
            check(!!table, `no "${AI_TABLE}" table in the backend`);
            const ai_saved = await be_table(be_s, table.id);
            results.observed.ai_table_columns = ai_saved.columns.map(c => `${c.name}:${c.type}`);
            check(
                results.observed.ai_table_columns.join() === 'Name:string,Amount:number,Date:date',
                `AI table columns are ${results.observed.ai_table_columns}`
            );
            await be('POST', '/file-directory/batch_delete', {
                token: be_s.token,
                body: { ids: [table.id] }
            });
        });
    }

    await step('delete_table', async () => {
        await page.locator('.h-tree .tree-wrapper').getByText(TABLE, { exact: true }).click();
        await page.locator('.h-tree .manage-items.active .remove-items').click();
        const confirm = page.locator('.confirm-dialog .el-dialog');
        await confirm.getByRole('button', { name: 'Confirm' }).click();
        await page.locator('.el-tabs__item', { hasText: TABLE }).waitFor({ state: 'detached' });
        check((await find_tables(be_s)).length === 0, 'table still exists in the backend');
    });

    // Light and dark (#290): the account menu's choice sets <html>'s data-theme and Element
    // Plus's `dark` class at once, turns the app's surfaces dark, and is saved on the account.
    // The account's own choice is put back at the end (production runs as a test account).
    await step('theme', async () => {
        const s = await be_session();
        const before = (await be('GET', `/auth/authorize?token=${s.token}`)).theme || 'system';
        const html_state = () =>
            page.evaluate(() => ({
                theme: document.documentElement.dataset.theme,
                dark_class: document.documentElement.classList.contains('dark'),
                stored: localStorage.getItem('invokedb:theme'),
                // The page's background (--h-bg), which follows the theme. Not the header: it
                // stays slate in light mode too (#301)
                page_bg: getComputedStyle(document.body).backgroundColor
            }));
        const lightness = rgb => {
            const [r, g, b] = (rgb.match(/\d+/g) || []).map(Number);
            return (Math.max(r, g, b) + Math.min(r, g, b)) / 2 / 255;
        };
        const choose = async choice => {
            const button = page.locator(`.account-menu-popper .theme-${choice}`);
            if (!(await button.isVisible())) {
                await page.locator('.layout .account-menu-button').click();
            }
            await button.click();
            await page.waitForFunction(c => localStorage.getItem('invokedb:theme') === c, choice);
        };
        const saved = async want => {
            for (let i = 0; i < 20; i++) {
                const me = await be('GET', `/auth/authorize?token=${s.token}`);
                if (me.theme === want) return true;
                await page.waitForTimeout(250);
            }
            return false;
        };

        await choose('dark');
        const dark = await html_state();
        results.observed.theme_dark = { ...dark, page_dark: lightness(dark.page_bg) < 0.3 };
        check(
            dark.theme === 'dark' && dark.dark_class,
            `dark theme not applied: ${JSON.stringify(dark)}`
        );
        check(lightness(dark.page_bg) < 0.3, `the page isn't dark: ${dark.page_bg}`);
        check(await saved('dark'), 'the dark theme was not saved on the account');

        await choose('light');
        const light = await html_state();
        results.observed.theme_light = { ...light, page_light: lightness(light.page_bg) > 0.7 };
        check(
            light.theme === 'light' && !light.dark_class,
            `light theme not applied: ${JSON.stringify(light)}`
        );
        check(lightness(light.page_bg) > 0.7, `the page isn't light: ${light.page_bg}`);

        await choose(before);
        check(await saved(before), `the account's theme (${before}) was not put back`);
        await page.keyboard.press('Escape');
    });

    // Signing out is in the account menu at the top right
    await step('logout', async () => {
        await page.locator('.layout .account-menu-button').click();
        await page.locator('.account-menu-popper .account-menu-signout').click();
        await page.waitForURL(u => u.href.startsWith(FE_URL) && !u.pathname.startsWith('/db'), {
            timeout: 15000
        });
        await page.locator('.home-page').waitFor();
    });
} catch {
    failed = true;
} finally {
    if (TRACE) {
        const trace = failed ? path.join(ARTIFACTS, 'trace.zip') : undefined;
        await context.tracing.stop(trace ? { path: trace } : undefined).catch(() => {});
        if (trace) console.log(`      trace: ${trace}`);
    }
    await browser.close();
    if (ai_stub) ai_stub.close();
    if (be_s) await be('GET', `/auth/logout?token=${be_s.token}`).catch(() => {});
    if (failed && !flag('--keep')) await delete_leftover_tables().catch(() => {});
}

results.observed.page_errors = results.page_errors;
delete results.page_errors;
results.ws_events = results.ws_events.map(e => e.event);
if (results.observed.page_errors.length) {
    console.log(`warn ${results.observed.page_errors.length} uncaught page error(s):`);
    for (const e of [...new Set(results.observed.page_errors)]) console.log(`      ${e}`);
}
if (OUT) fs.writeFileSync(OUT, JSON.stringify(results, null, 2) + '\n');
if (!failed && !ARTIFACTS) fs.rmSync(SHOT_DIR, { recursive: true, force: true });
process.exit(failed ? 1 : 0);

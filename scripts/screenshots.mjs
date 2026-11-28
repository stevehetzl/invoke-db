// The site's screenshots, taken from code (#399):
//   node scripts/screenshots.mjs [--base https://invokedb.com] [--only name[,name]] [--out dir]
//                                [--chrome] [--headed] [--list]
//
// Makes one fresh no-signup demo workspace (the home page's "Try the demo", #333: no
// credentials, always the same showcase tables) and runs every recipe below in it (or the ones
// --only names), writing <name>.png to packages/horizon-fe/src/assets/screenshots/ (--out to
// change). --base is the site (default production; a local stack is http://127.0.0.1:8000).
//
// The demo allows 3 workspaces a day per IP address, and this makes one per run, so a run that
// fails on "demo_limit" has to wait until tomorrow (or use a local stack).
//
// Every run looks the same: a fixed viewport and device scale factor, the dark theme, UTC, no
// animations, and CSS the script injects hides what changes per run (the demo banner with its
// expiry time, the account's email, the onboarding checklist, every date column's cells, since
// the showcase's dates are relative to the day it's made). The images are only written when
// their bytes changed, and the script says which did.
//
// It uses Playwright's own Chromium (`npx playwright install chromium` once); --chrome uses the
// installed Chrome instead, which renders fonts a little differently, so commit images from one
// or the other, not both (the screenshots workflow uses Playwright's Chromium).
//
// The images illustrate the Docs topics (/docs/<topic>, #409, #412:
// packages/horizon-fe/src/help/help-content), so a recipe is named <topic>-<what> after the topic
// that shows it. None captures the shared header (components/top-header); the grid recipes'
// size follows its height. Adding a screenshot is adding a
// recipe to RECIPES (a name, the table to open or none, the steps, then the element or region
// to capture) and an <img> to its topic.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const flag = name => args.includes(name);
const opt = name => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);

const BASE = (opt('--base') || 'https://invokedb.com').replace(/\/+$/, '');
const OUT = path.resolve(
    opt('--out') || path.join(ROOT, 'packages/horizon-fe/src/assets/screenshots')
);
const VIEWPORT = { width: 1280, height: 720 };
const SCALE = 2;
const PAD = 8;

const sleep = ms => new Promise(r => setTimeout(r, ms));

let page;
const grid = () => page.locator('.el-tab-pane:visible .h-data-grid');

// ---------- helpers for recipes ----------

async function open_table(name) {
    await page.locator('.h-tree .tree-wrapper').getByText(name, { exact: true }).first().click();
    await page.locator('.el-tabs__item', { hasText: name }).waitFor();
    await grid().locator('.ag-row[row-index="0"]').first().waitFor({ timeout: 30000 });
}

// The ag-grid col-id of the column whose header reads `label`
async function col_id(label) {
    const cells = grid().locator('.ag-header-row .ag-header-cell');
    const n = await cells.count();
    for (let i = 0; i < n; i++) {
        const text = await cells
            .nth(i)
            .locator('.grid-header-label')
            .innerText()
            .catch(() => '');
        if (text.trim() === label) return cells.nth(i).getAttribute('col-id');
    }
    throw new Error(`no column "${label}" in the grid`);
}

// A button of the grid's top bar, or under its More (…) menu when the bar is too narrow (#297)
async function click_top_bar(name) {
    const on_bar = grid().locator(`.${name === 'ask' ? 'ask-data' : name}-button button`);
    if ((await on_bar.count()) > 0) return on_bar.click();
    await grid().locator('.more-button button').click();
    await page.locator(`.more-menu .more-${name}:visible`).click();
}

// The smallest region holding every element, with a margin, kept inside the page
async function region(locators, pad = PAD) {
    const boxes = [];
    for (const l of locators) {
        const box = await l.boundingBox();
        if (!box) throw new Error(`nothing to capture: ${l}`);
        boxes.push(box);
    }
    const x = Math.max(0, Math.min(...boxes.map(b => b.x)) - pad);
    const y = Math.max(0, Math.min(...boxes.map(b => b.y)) - pad);
    const right = Math.min(VIEWPORT.width, Math.max(...boxes.map(b => b.x + b.width)) + pad);
    const bottom = Math.min(VIEWPORT.height, Math.max(...boxes.map(b => b.y + b.height)) + pad);
    return { x, y, width: right - x, height: bottom - y };
}

// A region's top part, `height` pixels high (at most down to the viewport's bottom)
async function top_of(locator, height) {
    const box = await locator.boundingBox();
    if (!box) throw new Error(`nothing to capture: ${locator}`);
    const h = Math.min(height, box.height, VIEWPORT.height - box.y);
    return { x: box.x, y: box.y, width: box.width, height: h };
}

// ---------- the recipes ----------
// name: the file (<name>.png); table: opened first (or none); steps(): what to do;
// capture(): a locator (its element) or a region { x, y, width, height }; keep_mouse: leave
// the mouse where the steps put it (a menu that closes when it leaves).

const RECIPES = [
    {
        name: 'tables-new-menu',
        about: "The tables pane's + menu (new folder, tables)",
        steps: async () => {
            await page.locator('.h-tree-controls .title-icon').click();
            await page.locator('.h-tree-menu-popper:visible').waitFor();
        },
        capture: () =>
            region(
                [page.locator('.h-tree-controls'), page.locator('.h-tree-menu-popper:visible')],
                16
            ),
        keep_mouse: true
    },
    {
        name: 'getting-started-table',
        about: "A table's top bar, headers, filters and first rows",
        table: 'products',
        capture: () => top_of(grid(), 260)
    },
    {
        name: 'tables-columns',
        about: 'Editing columns, with a column type menu open',
        table: 'products',
        steps: async () => {
            await grid().getByRole('button', { name: 'Edit Columns' }).click();
            const cells = grid().locator('.ag-header-row .ag-header-cell');
            await cells.locator('.grid-header.edit').first().waitFor();
            const values = await cells.evaluateAll(els =>
                els.map(e => e.querySelector('.grid-header-input input')?.value ?? null)
            );
            const i = values.indexOf('Category');
            if (i < 0) throw new Error('no editable "Category" header');
            await cells.nth(i).locator('.grid-header.edit .active-column-type').click();
            await cells.nth(i).locator('.grid-header-type__menu.show').waitFor();
        },
        capture: () => grid(),
        keep_mouse: true
    },
    {
        name: 'views-filter',
        about: 'The customers table filtered by city',
        table: 'customers',
        steps: async () => {
            const id = await col_id('City');
            const input = grid().locator(`.ag-floating-filter[col-id="${id}"] .custom-filter-text`);
            await input.pressSequentially('Lisbon'); // the filter listens for keyup
            // Until every row shown is in Lisbon
            const end = Date.now() + 15000;
            for (;;) {
                const cities = await grid()
                    .locator(`.ag-row[row-index] .ag-cell[col-id="${id}"]`)
                    .allInnerTexts();
                if (cities.length && cities.every(c => c.trim() === 'Lisbon')) break;
                if (Date.now() > end) throw new Error(`the filter shows ${cities}`);
                await sleep(250);
            }
        },
        capture: () => grid()
    },
    {
        name: 'tables-edit-cell',
        about: 'Editing a cell of the customers table',
        table: 'customers',
        steps: async () => {
            const id = await col_id('Name');
            await grid().locator(`.ag-row[row-index="2"] .ag-cell[col-id="${id}"]`).dblclick();
            await grid()
                .locator('.ag-cell-inline-editing input, .ag-popup-editor input')
                .first()
                .waitFor();
        },
        capture: () => grid()
    },
    {
        name: 'ai-dialog',
        about: "Ask AI's dialog on the orders table (nothing asked, so no AI is spent)",
        table: 'orders',
        steps: async () => {
            await click_top_bar('ask');
            await page.locator('.container-dialog .ask-dialog .ask-usage').waitFor();
        },
        capture: () => page.locator('.container-dialog .el-dialog')
    },
    {
        name: 'views-map',
        about: "The customers table's Customer map view",
        table: 'customers',
        steps: async () => {
            await grid().locator('.views-menu-button').click();
            await page
                .locator('.views-menu:visible .views-menu-item', { hasText: 'Customer map' })
                .click();
            await grid().locator('.map-view .map-svg').waitFor({ timeout: 30000 });
        },
        capture: () => grid()
    },
    {
        name: 'links-schema-diagram',
        about: 'The schema diagram of the showcase tables and their links',
        steps: async () => {
            await page.locator('.h-tree-controls .schema-diagram-button').click();
            await page
                .locator('.container-dialog .schema-diagram .schema-svg')
                .waitFor({ timeout: 30000 });
        },
        capture: () => page.locator('.container-dialog .el-dialog')
    },
    {
        name: 'api-dialog',
        about: "The products table's API dialog",
        table: 'products',
        steps: async () => {
            await click_top_bar('api');
            await page
                .locator('.container-dialog .api-dialog .api-dialog-tabs')
                .waitFor({ timeout: 30000 });
        },
        capture: () => top_of(page.locator('.container-dialog .el-dialog'), 560)
    }
];

// ---------- what changes per run ----------

const STEADY_CSS = `
    .demo-banner, .onboarding { display: none !important; }
    .account-email { visibility: hidden !important; }
    *, *::before, *::after { caret-color: transparent !important; }
`;

// Blank every date column's cells (the showcase's dates follow the day it was made)
async function blank_dates() {
    await page.evaluate(() => {
        const ids = [...document.querySelectorAll('.ag-header-cell[col-id]')]
            .filter(c => c.querySelector('.grid-header-type.date'))
            .map(c => c.getAttribute('col-id'));
        let style = document.getElementById('screenshots-dates');
        if (!style) {
            style = document.createElement('style');
            style.id = 'screenshots-dates';
            document.head.appendChild(style);
        }
        style.textContent = ids
            .map(id => `.ag-cell[col-id="${CSS.escape(id)}"] { color: transparent !important; }`)
            .join('\n');
    });
}

async function settle() {
    await page.evaluate(() => document.fonts.ready);
    await page.waitForLoadState('networkidle').catch(() => {});
    await sleep(500);
}

// ---------- the run ----------

if (flag('--help') || flag('-h') || flag('--list')) {
    if (!flag('--list')) {
        const head = fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\nimport ')[0];
        console.log(head.replace(/^\/\/ ?/gm, ''));
    }
    console.log('Recipes:');
    for (const r of RECIPES) console.log(`  ${r.name.padEnd(22)} ${r.about}`);
    process.exit(0);
}

const only = opt('--only');
const wanted = only ? only.split(',').map(s => s.trim()) : RECIPES.map(r => r.name);
const unknown = wanted.filter(n => !RECIPES.some(r => r.name === n));
if (unknown.length) {
    console.error(`unknown recipe(s): ${unknown.join(', ')} (see --list)`);
    process.exit(2);
}
const recipes = RECIPES.filter(r => wanted.includes(r.name));
fs.mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch({
    channel: flag('--chrome') ? 'chrome' : undefined,
    headless: !flag('--headed')
});
let failed = false;
try {
    const context = await browser.newContext({
        viewport: VIEWPORT,
        deviceScaleFactor: SCALE,
        colorScheme: 'dark',
        reducedMotion: 'reduce',
        timezoneId: 'UTC',
        locale: 'en-US'
    });
    // The app follows the device's theme unless the account chose one; a demo account hasn't
    await context.addInitScript(() => {
        try {
            localStorage.setItem('invokedb:theme', 'dark');
        } catch {}
    });
    page = await context.newPage();
    page.setDefaultTimeout(20000);

    console.log(`making a demo workspace on ${BASE}`);
    await page.goto(`${BASE}/`);
    await page.locator('.try-demo').first().click();
    const started = await Promise.race([
        page.waitForURL(u => u.pathname.startsWith('/app'), { timeout: 60000 }).then(() => true),
        page
            .locator('.banner-demo-error')
            .waitFor({ timeout: 60000 })
            .then(() => false)
    ]);
    if (!started) {
        const why = (await page.locator('.banner-demo-error').innerText()).trim();
        throw new Error(`the demo didn't start: ${why}`);
    }

    for (const recipe of recipes) {
        const t0 = Date.now();
        // A fresh page for every recipe: open tabs aren't kept across a load
        await page.goto(`${BASE}/app`);
        await page.addStyleTag({ content: STEADY_CSS });
        await page.locator('.h-tree .tree-wrapper').waitFor();
        await page.mouse.move(0, 0);
        if (recipe.table) await open_table(recipe.table);
        if (recipe.steps) await recipe.steps();
        if (!recipe.keep_mouse) await page.mouse.move(0, 0);
        await blank_dates();
        await settle();
        const target = await recipe.capture();
        const opts = { animations: 'disabled', caret: 'hide', scale: 'device' };
        const png =
            typeof target.screenshot === 'function'
                ? await target.screenshot(opts)
                : await page.screenshot({ ...opts, clip: target });
        const file = path.join(OUT, `${recipe.name}.png`);
        const same = fs.existsSync(file) && fs.readFileSync(file).equals(png);
        if (!same) fs.writeFileSync(file, png);
        const secs = ((Date.now() - t0) / 1000).toFixed(1);
        console.log(`${same ? 'same   ' : 'changed'} ${path.relative(ROOT, file)} (${secs}s)`);
    }
} catch (ex) {
    failed = true;
    console.error(`FAIL ${ex.message.split('\n').slice(0, 6).join('\n     ')}`);
} finally {
    await browser.close();
}
process.exit(failed ? 1 : 0);

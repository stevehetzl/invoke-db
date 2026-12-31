# Frontend

Covers `packages/horizon-fe`: the site (`src/view/`), the app (`src/components/`, `src/core/`), the
Docs topics (`src/help/`), the build and the screenshots.

## Code

- Vue 3, Options API. Components are often split into `index.vue`, `<name>.html` (`<template src>`),
  `<name>.js` and `.scss`. Keep that split when you edit one.
- `lodash` is imported explicitly. There is no jQuery: use the DOM API.
- `this.$bus` (`@/core/bus`) has `$on`, `$off` and `$emit`. Remove your handler in `beforeUnmount`.
  For new code prefer props, emits or the store.
- `src/**/*.js` is type-checked (`checkJs`) except files marked `// @ts-nocheck`; drop the marker
  when you fix one. `.vue` files aren't checked.
- The build is Vite 8 (`vite.config.js`), fed its env by `scripts/env.sh`. It fails in CI on Sass
  deprecation warnings and warns when a chunk is over its budget.
- It writes hidden source maps, which the admin area reads for error stacks. Keep them.

## Two areas, one app

- The public site is at `/` and the signed-in app at `/db`. Use `APP_PATH` (`core/app-path.js`),
  never a literal path. Old `/app/...` links redirect to `/db` (#413), old help links to `/docs`:
  bookmarks, emails and Stripe return links use them, so keep both.
- Their global stylesheets clash, so each shell (`view/site.vue`, `components/app.vue`) is
  lazy-loaded and its CSS is scoped to a class on `<html>` (`site-area`, `app-area`) that `router.js`
  sets (#130). New area-wide CSS goes in that area's `stylesheet.scss`. **Don't import global CSS
  anywhere else**; `main.js` has the only exceptions. Route pages are lazy-loaded.
- The app's shell is kept alive on site pages (#418): its tabs, websocket and bus handlers go on.
  DOM work on the way back goes in `activated`.
- **Logging out and deleting the account are full page loads on purpose**: that drops the account's
  in-memory data and the websocket.
- Both areas share one header, `components/top-header` (#412), with its own styles. Pages leave 56px
  for it and have no nav of their own.

## Colours and Element Plus

- Every colour is a token, `var(--h-<name>)`, from `theme-tokens.scss` (#290). Add a new one to both
  `$light` and `$dark`; text must pass WCAG AA. Literals are only for what looks the same in both
  themes.
- `core/theme.js` sets the theme, and `index.html`'s inline script does the same before first paint.
  Keep the two in step.
- **An `<el-*>` component that isn't registered in `main.js` renders as nothing, silently** (#343).
- The Element Plus theme is imported once, in `main.js`: in a lazy chunk it once loaded after the
  app's styles in production and overrode its nav. Colours are overridden in `element-theme.scss`.
- Horizontal `el-menu`s need `:ellipsis="false"`. Use `link` buttons, not `type="text"`, and icons
  from `@element-plus/icons-vue`.

## The grid (ag-grid 36)

- The API comes from `onGridReady`. Keep grid options, column defs and the API out of reactive data
  (`markRaw`, or set them in `created()`).
- `h-data-grid.js` registers only the modules it uses. A new grid option or `api.*` call may need one
  more; in dev, ag-grid's error #200 names it.
- `stylesheet.scss` styles the grid. `grid-theme.js` only switches off what would draw over it.
- `.ag-header-viewport` is `overflow: visible` for the header menus, so ag-grid can't scroll the
  header: `body_scrolled` does.
- Live changes refresh the grid once, and not while a cell is being edited, rows are added or
  columns are edited.

## Account page (#342)

- One section at a time, from `?section=`. Link to a section by name, never rely on the default.
- A section's form mounts after the account has loaded, so a watcher that copies a prop into it needs
  `immediate: true` (#348).

## Docs topics and the changelog

- There is one set of docs, in `src/help/`, shown at `/docs/:topic` to everyone. **When a feature
  changes, update its topic.** Inside one, link with `link('<id>')`, never a literal path. `in_app`
  is for links to the app's own pages.
- The `api` topic's `h2` ids are link targets (`/docs/api#<call>`): don't rename them.
- `/changelog` is built from merged `enhancement` PRs (`scripts/changelog.mjs`) before every deploy;
  the copy in the repo is a fallback (#219, #259). A removed feature's PR goes in its `SKIP`.

## Screenshots (`scripts/screenshots.mjs`)

- One recipe per image, named `<topic>-<what>` after the Docs topic that shows it. Keep recipes and
  the topics' `shot()`s in step. A topic hides an image that isn't there.
- It runs in a fresh demo workspace on production by default, 3 a day per IP; `--base` uses a local
  stack. When a UI change alters a screen (`--list`), say so in the PR.

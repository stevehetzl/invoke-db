# The site image (the compose file's `site` service; build context: packages/horizon-fe): the
# built frontend in /site, and what publish-site.sh needs to put it on the `site` volume, which
# the web container (stock Caddy) serves (#454). It runs once per deploy and exits; Caddy keeps
# running. The publish script and the Caddyfile are mounted by the compose file.
FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
# The changelog page (#259): the copy cd.yml publishes before each deploy, if it can be fetched
# and is a list; otherwise the file in the repo stays. Public repo, so no token.
ARG CHANGELOG_URL=https://github.com/stevehetzl/invoke-db/releases/download/changelog/changelog.json
# Changes on every deploy (release.sh), so Docker's cache never skips the fetch below, also when
# the frontend's files didn't change (a backend-only enhancement still reaches the changelog)
ARG CHANGELOG_STAMP=none
RUN echo "changelog stamp: $CHANGELOG_STAMP" && CHANGELOG_URL="$CHANGELOG_URL" node -e "const f='src/view/pages/changelog/changelog.json'; fetch(process.env.CHANGELOG_URL, { signal: AbortSignal.timeout(20000) }).then(r => r.ok ? r.json() : Promise.reject(new Error('HTTP ' + r.status))).then(j => { if (!Array.isArray(j) || !j.every(e => e && e.date && e.number && e.title)) throw new Error('not a changelog'); require('fs').writeFileSync(f, JSON.stringify(j, null, 4) + '\n'); console.log('changelog: ' + j.length + ' entries from the release'); }).catch(e => console.log('changelog: kept the repo copy (' + e.message + ')'));"
RUN rm -f public/env.txt && npm run build

FROM alpine:3
# coreutils: `mv -T`, the atomic switch to the new release. caddy: `caddy validate` checks the
# Caddyfile before it's published (the binary of the image the web container runs).
RUN apk add --no-cache coreutils
COPY --from=caddy:2-alpine /usr/bin/caddy /usr/bin/caddy
COPY --from=build /app/dist /site

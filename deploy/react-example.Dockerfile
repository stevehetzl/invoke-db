# The support desk's server (examples/react-example, #340, #398) and both its frontends, served
# by Caddy at https://examples.<SITE_DOMAIN>/react-example (React) and /angular-example (Angular,
# examples/angular-example, #396). Build context: examples/ (both apps import the invokedb client
# from examples/node-example). The server uses only Node's own modules, so the runtime image
# has no node_modules.
FROM node:22-slim AS build
COPY node-example/src /examples/node-example/src

WORKDIR /examples/react-example
COPY react-example/package.json react-example/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY react-example/ ./
RUN npm run build

WORKDIR /examples/angular-example
ENV NG_CLI_ANALYTICS=false
COPY angular-example/package.json angular-example/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY angular-example/ ./
RUN npm run build

FROM node:22-slim
ENV NODE_ENV=production
# The Angular build, served at ANGULAR_BASE_PATH (/angular-example by default)
ENV ANGULAR_STATIC_DIR=/app/angular-dist
WORKDIR /app
COPY --from=build /examples/react-example/package.json ./
COPY --from=build /examples/react-example/server ./server
COPY --from=build /examples/react-example/seed/seed.json ./seed/seed.json
COPY --from=build /examples/react-example/dist ./dist
COPY --from=build /examples/angular-example/dist/browser ./angular-dist
RUN rm -rf server/test
USER node
EXPOSE 8080
CMD ["node", "server/index.mjs"]

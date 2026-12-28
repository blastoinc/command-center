FROM node:22-bookworm-slim AS build
WORKDIR /app/web
COPY web/package.json ./
RUN npm install --no-audit --no-fund
COPY shared ../shared
COPY web ./
RUN npm run build && ./node_modules/.bin/esbuild worker/server.ts --platform=node --conditions=embedded --loader:.wasm=binary --target=node22 --external:cloudflare:sockets --bundle --format=esm --minify --legal-comments=none --banner:js="import{createRequire}from'node:module';const require=createRequire(import.meta.url);" --outfile=server.mjs && find dist -name '*.map' -delete

FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends postgresql-client ca-certificates && rm -rf /var/lib/apt/lists/* && mkdir /data && chown node:node /data
WORKDIR /app
COPY --from=build /app/web/dist ./dist
COPY --from=build /app/web/server.mjs ./
ENV HOST=0.0.0.0 SQLITE_PATH=/data/state OBJECT_PATH=/data/objects
USER node
EXPOSE 8080
CMD ["node","server.mjs"]

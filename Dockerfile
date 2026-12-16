# Origin MCP over streamable HTTP, for running behind an MCP hub. Build: docker build -t origin-mcp .
FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.json ./
RUN npm ci --ignore-scripts
COPY src ./src
RUN npm run build && npm prune --omit=dev

FROM node:24-alpine
ENV NODE_ENV=production \
    ORIGIN_MCP_HTTP_HOST=0.0.0.0 ORIGIN_MCP_HTTP_PORT=8080 \
    ORIGIN_MCP_SESSION_FILE=/data/session.json ORIGIN_MCP_JOURNAL_FILE=/data/changes.jsonl
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
USER node
EXPOSE 8080
HEALTHCHECK --interval=60s --timeout=5s CMD wget -qO- http://127.0.0.1:8080/healthz >/dev/null || exit 1
CMD ["node", "dist/cli.js", "serve"]

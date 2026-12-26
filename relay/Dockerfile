FROM node:22-alpine AS source
WORKDIR /src
COPY . .
RUN test -f relay/package.json || { echo "Build from the repository root: docker build -f relay/Dockerfile -t pleiad-relay ." >&2; exit 1; }

FROM node:22-alpine
WORKDIR /app
COPY --from=source /src/relay/package.json /src/relay/package-lock.json ./
RUN npm ci --omit=dev
COPY --from=source /src/relay/server.mjs /src/relay/pages.mjs ./relay/
COPY --from=source /src/relay/rows/ ./relay/rows/
COPY --from=source /src/relay/items/ ./relay/items/
COPY --from=source /src/core/ ./core/
COPY --from=source /src/web/ ./web/
RUN mkdir /data && chown node:node /data
USER node
ENV PORT=8080
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s CMD wget -qO- http://127.0.0.1:8080/healthz || exit 1
CMD ["node", "relay/server.mjs"]

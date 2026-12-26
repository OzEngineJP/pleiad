FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY server.mjs ./
COPY rows/contract.mjs rows/http.mjs rows/sqlite.mjs ./rows/
COPY items/contract.mjs items/http.mjs items/sqlite.mjs ./items/
RUN mkdir /data && chown node:node /data
USER node
ENV PORT=8080
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s CMD wget -qO- http://127.0.0.1:8080/healthz || exit 1
CMD ["node", "server.mjs"]

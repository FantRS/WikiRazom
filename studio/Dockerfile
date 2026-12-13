FROM node:22-alpine
WORKDIR /app
# залежності (лише @anthropic-ai/sdk для помічника ІІ; без нього сервер теж працює)
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY server.js app.js agent-docs.md ./
COPY lib ./lib
COPY public ./public
COPY scripts ./scripts
COPY data/seed.json ./data/seed.json
RUN mkdir -p /data && chown -R node:node /data /app/data
ENV PORT=8080 HOST=0.0.0.0 DATA_DIR=/data NODE_ENV=production
VOLUME ["/data"]
EXPOSE 8080
USER node
HEALTHCHECK --interval=15s --timeout=3s --start-period=10s CMD wget -qO- http://127.0.0.1:${PORT:-8080}/api/health || exit 1
CMD ["node", "server.js"]

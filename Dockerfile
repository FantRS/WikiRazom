# Не перевірено на цій машині: Docker тут недоступний, образ не збирався і не запускався.

# Залежності встановлюються для всього воркспейсу (server, web) з lock-файлу.
FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY server/package.json server/
COPY web/package.json web/
RUN npm ci

# Збираємо SPA. Серверний код запускається через tsx без окремої компіляції.
FROM deps AS build
COPY . .
RUN npm run build -w web

FROM node:22-alpine AS runtime
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000
WORKDIR /app
RUN addgroup -S app && adduser -S -G app app \
 && mkdir -p /app/data && chown app:app /app/data
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/package.json ./
COPY --from=build /app/server ./server
COPY --from=build /app/studio ./studio
COPY --from=build /app/web/dist ./web/dist
# Дані схем студії й вкладення лежать у томі, поза образом: перестворення контейнера їх не губить.
ENV STUDIO_DATA_DIR=/app/data/studio
USER app
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -q -O /dev/null "http://127.0.0.1:${PORT}/api/health" || exit 1
CMD ["npx", "tsx", "server/src/index.ts"]

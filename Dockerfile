# --- frontend ---
FROM node:22-alpine AS web
WORKDIR /src
COPY frontend/package*.json ./
RUN npm ci
COPY frontend/ ./
RUN npx ng build

# --- backend ---
FROM node:22-alpine AS api
WORKDIR /src
COPY backend/package*.json ./
RUN npm ci
COPY backend/ ./
RUN npm run build && npm prune --omit=dev

# --- runtime ---
FROM node:22-alpine
ENV NODE_ENV=production PORT=8080 \
    KUBOPS_STATIC_DIR=/app/public \
    KUBOPS_JOURNAL_FILE=/data/journal.jsonl
WORKDIR /app
COPY --from=api /src/node_modules ./node_modules
COPY --from=api /src/dist ./dist
COPY --from=api /src/package.json ./
COPY --from=web /src/dist/frontend/browser ./public
RUN mkdir /data && chown node:node /data
USER node
EXPOSE 8080
CMD ["node", "dist/server.js"]

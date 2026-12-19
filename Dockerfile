FROM node:22-alpine AS builder
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY tsconfig.server.json tsconfig.client.json ./
COPY src ./src
COPY scripts ./scripts
COPY public ./public

RUN npm run build
RUN npm prune --omit=dev

FROM node:22-alpine AS runner
WORKDIR /app

ENV NODE_ENV=production

COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/dist-agent ./dist-agent
COPY --from=builder /app/public ./public

EXPOSE 3000

CMD ["node", "dist/server.js"]

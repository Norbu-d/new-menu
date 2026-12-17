# syntax=docker/dockerfile:1
# One image for the app and for the migrate step (ops/deploy.sh). Debian slim, not Alpine: Prisma's
# engines and argon2's prebuilt binaries both target glibc.

FROM node:20-bookworm-slim AS build
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends openssl python3 make g++ && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json ./
COPY prisma ./prisma
COPY src ./src
# prisma (CLI) is a runtime dependency: the migrate step runs `prisma migrate deploy` from this image.
# Generate AFTER pruning so the generated client in node_modules/.prisma is certainly kept.
RUN npx prisma generate && npm run build && npm prune --omit=dev && npx prisma generate

FROM node:20-bookworm-slim
ENV NODE_ENV=production \
    TZ=Asia/Thimphu \
    PORT=3000
RUN apt-get update && apt-get install -y --no-install-recommends openssl tzdata && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
COPY --chown=node:node package.json ./
COPY --chown=node:node prisma ./prisma
COPY --chown=node:node public ./public
COPY --chown=node:node ops/*.mjs ./ops/
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/server.js"]

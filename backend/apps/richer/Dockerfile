FROM node:24-bookworm AS build
WORKDIR /app
ARG VITE_API_BASE_PATH=/trada/richer/api
ENV VITE_API_BASE_PATH=$VITE_API_BASE_PATH
ARG TRADA_RELEASE_COMMIT
ENV TRADA_RELEASE_COMMIT=$TRADA_RELEASE_COMMIT
RUN node -e 'if (!/^[0-9a-f]{40}$/.test(process.env.TRADA_RELEASE_COMMIT || "")) throw new Error("TRADA_RELEASE_COMMIT must be the full Git SHA; run scripts/release/prepare-container-release.mjs first")'

COPY package.json package-lock.json ./
COPY packages/contracts/package.json ./packages/contracts/package.json
COPY packages/shared/package.json ./packages/shared/package.json
COPY packages/backend-kit/package.json ./packages/backend-kit/package.json
COPY frontend/packages/ui/package.json ./frontend/packages/ui/package.json
COPY frontend/apps/richer/package.json ./frontend/apps/richer/package.json
COPY backend/apps/richer/package.json ./backend/apps/richer/package.json
RUN npm ci --workspace ./packages/contracts --workspace ./packages/shared --workspace ./packages/backend-kit --workspace ./frontend/packages/ui --workspace ./frontend/apps/richer --workspace ./backend/apps/richer

COPY packages/contracts ./packages/contracts
COPY packages/shared ./packages/shared
COPY packages/backend-kit ./packages/backend-kit
COPY tooling/config-presets ./tooling/config-presets
COPY scripts/release ./scripts/release
COPY .trada-release.json ./.trada-release.json
COPY frontend/packages/ui ./frontend/packages/ui
COPY frontend/apps/richer ./frontend/apps/richer
COPY backend/apps/richer ./backend/apps/richer
RUN npm --workspace ./packages/contracts run build
RUN npm --workspace ./packages/shared run build
RUN npm --workspace ./packages/backend-kit run build
RUN npm --workspace ./frontend/packages/ui run build
RUN npm --workspace ./frontend/apps/richer run build
RUN npm --workspace ./backend/apps/richer run build

FROM node:24-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production

COPY package.json package-lock.json ./
COPY packages/contracts/package.json ./packages/contracts/package.json
COPY packages/shared/package.json ./packages/shared/package.json
COPY packages/backend-kit/package.json ./packages/backend-kit/package.json
COPY backend/apps/richer/package.json ./backend/apps/richer/package.json
RUN npm ci --omit=dev --workspace ./packages/contracts --workspace ./packages/shared --workspace ./packages/backend-kit --workspace ./backend/apps/richer

COPY --from=build /app/packages/contracts/dist ./packages/contracts/dist
COPY --from=build /app/packages/shared/dist ./packages/shared/dist
COPY --from=build /app/packages/backend-kit/dist ./packages/backend-kit/dist
COPY --from=build /app/backend/apps/richer/dist-server ./backend/apps/richer/dist-server
COPY --from=build /app/backend/apps/richer/drizzle ./backend/apps/richer/drizzle

WORKDIR /app/backend/apps/richer
EXPOSE 8795
CMD ["sh", "-c", "npm run db:migrate:server && npm run start"]

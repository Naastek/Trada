FROM node:24-bookworm AS build
WORKDIR /app
ARG VITE_API_BASE_PATH=/trada/richer/api
ENV VITE_API_BASE_PATH=$VITE_API_BASE_PATH
ARG TRADA_RELEASE_COMMIT
ENV TRADA_RELEASE_COMMIT=$TRADA_RELEASE_COMMIT
RUN node -e 'if (!/^[0-9a-f]{40}$/.test(process.env.TRADA_RELEASE_COMMIT || "")) throw new Error("TRADA_RELEASE_COMMIT must be the full Git SHA; run trada/tooling/scripts/release/prepare-container-release.mjs first")'

COPY package.json package-lock.json ./
COPY trada/foundation/contracts/package.json ./trada/foundation/contracts/package.json
COPY trada/foundation/shared/package.json ./trada/foundation/shared/package.json
COPY trada/foundation/backend-kit/package.json ./trada/foundation/backend-kit/package.json
COPY packages/trada-core-db/package.json ./packages/trada-core-db/package.json
COPY trada/design-system/package.json ./trada/design-system/package.json
COPY frontend/apps/richer/package.json ./frontend/apps/richer/package.json
COPY backend/apps/richer/package.json ./backend/apps/richer/package.json
RUN npm ci --workspace ./trada/foundation/contracts --workspace ./trada/foundation/shared --workspace ./trada/foundation/backend-kit --workspace ./packages/trada-core-db --workspace ./trada/design-system --workspace ./frontend/apps/richer --workspace ./backend/apps/richer

COPY trada/foundation/contracts ./trada/foundation/contracts
COPY trada/foundation/shared ./trada/foundation/shared
COPY trada/foundation/backend-kit ./trada/foundation/backend-kit
COPY packages/trada-core-db ./packages/trada-core-db
COPY trada/tooling/config-presets ./trada/tooling/config-presets
COPY trada/tooling/scripts/release ./trada/tooling/scripts/release
COPY trada/tooling/scripts/ops/public-static-files.mjs trada/tooling/scripts/ops/public-static-files.d.mts ./trada/tooling/scripts/ops/
COPY .trada-release.json ./.trada-release.json
COPY trada/design-system ./trada/design-system
COPY frontend/apps/richer ./frontend/apps/richer
COPY frontend/integrations/feishuIdentity ./frontend/integrations/feishuIdentity
COPY frontend/integrations/themePreference ./frontend/integrations/themePreference
COPY frontend/integrations/passAuthSession.ts ./frontend/integrations/passAuthSession.ts
COPY backend/apps/richer ./backend/apps/richer
RUN npm --workspace ./trada/foundation/contracts run build
RUN npm --workspace ./trada/foundation/shared run build
RUN npm --workspace ./trada/foundation/backend-kit run build
RUN npm --workspace ./packages/trada-core-db run build
RUN npm --workspace ./trada/design-system run build
RUN npm --workspace ./frontend/apps/richer run build
RUN npm --workspace ./backend/apps/richer run build

FROM node:24-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production

COPY package.json package-lock.json ./
COPY trada/foundation/contracts/package.json ./trada/foundation/contracts/package.json
COPY trada/foundation/shared/package.json ./trada/foundation/shared/package.json
COPY trada/foundation/backend-kit/package.json ./trada/foundation/backend-kit/package.json
COPY packages/trada-core-db/package.json ./packages/trada-core-db/package.json
COPY backend/apps/richer/package.json ./backend/apps/richer/package.json
RUN npm ci --omit=dev --workspace ./trada/foundation/contracts --workspace ./trada/foundation/shared --workspace ./trada/foundation/backend-kit --workspace ./packages/trada-core-db --workspace ./backend/apps/richer

COPY --from=build /app/trada/foundation/contracts/dist ./trada/foundation/contracts/dist
COPY --from=build /app/trada/foundation/shared/dist ./trada/foundation/shared/dist
COPY --from=build /app/trada/foundation/backend-kit/dist ./trada/foundation/backend-kit/dist
COPY --from=build /app/packages/trada-core-db/dist ./packages/trada-core-db/dist
COPY --from=build /app/backend/apps/richer/dist-server ./backend/apps/richer/dist-server
COPY --from=build /app/backend/apps/richer/drizzle ./backend/apps/richer/drizzle

WORKDIR /app/backend/apps/richer
EXPOSE 8795
CMD ["sh", "-c", "node dist-server/server/db/migrate.js && exec node dist-server/server/index.js"]

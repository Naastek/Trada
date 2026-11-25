FROM node:24-bookworm AS build
WORKDIR /app
ARG TRADA_RELEASE_COMMIT
ENV TRADA_RELEASE_COMMIT=$TRADA_RELEASE_COMMIT
RUN node -e 'if (!/^[0-9a-f]{40}$/.test(process.env.TRADA_RELEASE_COMMIT || "")) throw new Error("TRADA_RELEASE_COMMIT must be the full Git SHA; run trada/tooling/scripts/release/prepare-container-release.mjs first")'

COPY package.json package-lock.json ./
COPY trada/foundation/contracts/package.json ./trada/foundation/contracts/package.json
COPY trada/foundation/shared/package.json ./trada/foundation/shared/package.json
COPY trada/foundation/backend-kit/package.json ./trada/foundation/backend-kit/package.json
COPY packages/trada-core-db/package.json ./packages/trada-core-db/package.json
COPY backend/apps/stoka/package.json ./backend/apps/stoka/package.json
RUN npm ci --workspace ./trada/foundation/contracts --workspace ./trada/foundation/shared --workspace ./trada/foundation/backend-kit --workspace ./packages/trada-core-db --workspace ./backend/apps/stoka

COPY trada/foundation/contracts ./trada/foundation/contracts
COPY trada/foundation/shared ./trada/foundation/shared
COPY trada/foundation/backend-kit ./trada/foundation/backend-kit
COPY packages/trada-core-db ./packages/trada-core-db
COPY trada/tooling/config-presets ./trada/tooling/config-presets
COPY trada/tooling/scripts/release ./trada/tooling/scripts/release
COPY trada/tooling/scripts/ops/public-static-files.mjs trada/tooling/scripts/ops/public-static-files.d.mts ./trada/tooling/scripts/ops/
COPY .trada-release.json ./.trada-release.json
COPY backend/apps/stoka ./backend/apps/stoka
RUN npm --workspace ./backend/apps/stoka run build

FROM node:24-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production

COPY package.json package-lock.json ./
COPY trada/foundation/contracts/package.json ./trada/foundation/contracts/package.json
COPY trada/foundation/shared/package.json ./trada/foundation/shared/package.json
COPY trada/foundation/backend-kit/package.json ./trada/foundation/backend-kit/package.json
COPY packages/trada-core-db/package.json ./packages/trada-core-db/package.json
COPY backend/apps/stoka/package.json ./backend/apps/stoka/package.json
RUN npm ci --omit=dev --workspace ./trada/foundation/contracts --workspace ./trada/foundation/shared --workspace ./trada/foundation/backend-kit --workspace ./packages/trada-core-db --workspace ./backend/apps/stoka

COPY --from=build /app/trada/foundation/contracts/dist ./trada/foundation/contracts/dist
COPY --from=build /app/trada/foundation/shared/dist ./trada/foundation/shared/dist
COPY --from=build /app/trada/foundation/backend-kit/dist ./trada/foundation/backend-kit/dist
COPY --from=build /app/packages/trada-core-db/dist ./packages/trada-core-db/dist
COPY --from=build /app/backend/apps/stoka/dist-server ./backend/apps/stoka/dist-server
COPY --from=build /app/backend/apps/stoka/drizzle ./backend/apps/stoka/drizzle

WORKDIR /app/backend/apps/stoka
EXPOSE 3000
CMD ["sh", "-c", "node dist-server/server/db/migrate.js && node dist-server/server/db/seed.js && exec node dist-server/server/index.js"]

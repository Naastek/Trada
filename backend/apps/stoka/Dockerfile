FROM node:24-slim AS build
WORKDIR /app
ARG VITE_API_BASE_PATH=/trada/stoka/api
ENV VITE_API_BASE_PATH=$VITE_API_BASE_PATH

RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 \
  && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
COPY packages/contracts/package.json ./packages/contracts/package.json
COPY packages/shared/package.json ./packages/shared/package.json
COPY packages/backend-kit/package.json ./packages/backend-kit/package.json
COPY frontend/packages/ui/package.json ./frontend/packages/ui/package.json
COPY frontend/apps/stoka/package.json ./frontend/apps/stoka/package.json
COPY backend/apps/stoka/package.json ./backend/apps/stoka/package.json
RUN npm ci --workspace ./frontend/apps/stoka --workspace ./backend/apps/stoka

COPY packages/contracts ./packages/contracts
COPY packages/shared ./packages/shared
COPY packages/backend-kit ./packages/backend-kit
COPY tooling/config-presets ./tooling/config-presets
COPY frontend/packages/ui ./frontend/packages/ui
COPY frontend/apps/stoka ./frontend/apps/stoka
COPY backend/apps/stoka ./backend/apps/stoka
RUN npm --workspace ./frontend/apps/stoka run build
RUN npm --workspace ./backend/apps/stoka run build

FROM node:24-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production
ENV FRONTEND_DIST_PATH=/app/frontend/apps/stoka/dist

COPY package.json package-lock.json ./
COPY packages/contracts/package.json ./packages/contracts/package.json
COPY packages/shared/package.json ./packages/shared/package.json
COPY packages/backend-kit/package.json ./packages/backend-kit/package.json
COPY backend/apps/stoka/package.json ./backend/apps/stoka/package.json
RUN npm ci --omit=dev --workspace ./backend/apps/stoka

COPY --from=build /app/packages/contracts/dist ./packages/contracts/dist
COPY --from=build /app/packages/shared/dist ./packages/shared/dist
COPY --from=build /app/packages/backend-kit/dist ./packages/backend-kit/dist
COPY --from=build /app/frontend/apps/stoka/dist ./frontend/apps/stoka/dist
COPY --from=build /app/backend/apps/stoka/dist-server ./backend/apps/stoka/dist-server
COPY --from=build /app/backend/apps/stoka/drizzle ./backend/apps/stoka/drizzle

WORKDIR /app/backend/apps/stoka
EXPOSE 3000
CMD ["sh", "-c", "npm run db:migrate:server && npm run db:seed:server && npm run start"]

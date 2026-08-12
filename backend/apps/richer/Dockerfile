FROM node:24-bookworm AS build
WORKDIR /app
ARG VITE_API_BASE_PATH=/trada/richer/api
ENV VITE_API_BASE_PATH=$VITE_API_BASE_PATH

COPY package.json package-lock.json ./
COPY packages/contracts/package.json ./packages/contracts/package.json
COPY packages/shared/package.json ./packages/shared/package.json
COPY packages/backend-kit/package.json ./packages/backend-kit/package.json
COPY packages/document-text/package.json ./packages/document-text/package.json
COPY frontend/packages/ui/package.json ./frontend/packages/ui/package.json
COPY frontend/apps/richer/package.json ./frontend/apps/richer/package.json
COPY backend/apps/richer/package.json ./backend/apps/richer/package.json
RUN npm ci --workspace ./packages/contracts --workspace ./packages/shared --workspace ./packages/backend-kit --workspace ./packages/document-text --workspace ./frontend/packages/ui --workspace ./frontend/apps/richer --workspace ./backend/apps/richer

COPY packages/contracts ./packages/contracts
COPY packages/shared ./packages/shared
COPY packages/backend-kit ./packages/backend-kit
COPY packages/document-text ./packages/document-text
COPY tooling/config-presets ./tooling/config-presets
COPY frontend/packages/ui ./frontend/packages/ui
COPY frontend/apps/richer ./frontend/apps/richer
COPY backend/apps/richer ./backend/apps/richer
RUN npm --workspace ./packages/contracts run build
RUN npm --workspace ./packages/shared run build
RUN npm --workspace ./packages/backend-kit run build
RUN npm --workspace ./packages/document-text run build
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
COPY packages/document-text/package.json ./packages/document-text/package.json
COPY backend/apps/richer/package.json ./backend/apps/richer/package.json
RUN npm ci --omit=dev --workspace ./packages/contracts --workspace ./packages/shared --workspace ./packages/backend-kit --workspace ./packages/document-text --workspace ./backend/apps/richer

COPY --from=build /app/packages/contracts/dist ./packages/contracts/dist
COPY --from=build /app/packages/shared/dist ./packages/shared/dist
COPY --from=build /app/packages/backend-kit/dist ./packages/backend-kit/dist
COPY --from=build /app/packages/document-text/dist ./packages/document-text/dist
COPY --from=build /app/backend/apps/richer/dist-server ./backend/apps/richer/dist-server
COPY --from=build /app/backend/apps/richer/drizzle ./backend/apps/richer/drizzle

WORKDIR /app/backend/apps/richer
EXPOSE 8795
CMD ["sh", "-c", "npm run db:migrate:server && npm run start"]

FROM node:24-slim AS build
WORKDIR /app
ARG VITE_API_BASE_PATH=/stoka/api
ENV VITE_API_BASE_PATH=$VITE_API_BASE_PATH

COPY package.json package-lock.json ./
COPY packages/shared/package.json ./packages/shared/package.json
COPY packages/ui/package.json ./packages/ui/package.json
COPY apps/stoka/package.json ./apps/stoka/package.json
RUN npm ci --workspace ./apps/stoka

COPY packages/shared ./packages/shared
COPY packages/ui ./packages/ui
COPY apps/stoka ./apps/stoka
RUN npm --workspace ./apps/stoka run build

FROM node:24-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production

COPY package.json package-lock.json ./
COPY packages/shared/package.json ./packages/shared/package.json
COPY packages/ui/package.json ./packages/ui/package.json
COPY apps/stoka/package.json ./apps/stoka/package.json
RUN npm ci --omit=dev --workspace ./apps/stoka

COPY --from=build /app/packages/shared/dist ./packages/shared/dist
COPY --from=build /app/packages/ui ./packages/ui
COPY --from=build /app/apps/stoka/dist ./apps/stoka/dist
COPY --from=build /app/apps/stoka/dist-server ./apps/stoka/dist-server
COPY --from=build /app/apps/stoka/drizzle ./apps/stoka/drizzle

WORKDIR /app/apps/stoka
EXPOSE 3000
CMD ["sh", "-c", "npm run db:migrate:server && npm run db:seed:server && npm run start:server"]

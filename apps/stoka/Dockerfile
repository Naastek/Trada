FROM node:24-slim AS build
WORKDIR /app
ARG VITE_API_BASE_PATH=/stoka/api
ENV VITE_API_BASE_PATH=$VITE_API_BASE_PATH

COPY package.json package-lock.json ./
COPY packages/shared/package.json ./packages/shared/package.json
COPY apps/stoka/package.json ./apps/stoka/package.json
RUN npm ci --workspace ./apps/stoka

COPY packages/shared ./packages/shared
COPY apps/stoka ./apps/stoka
RUN npm --workspace ./apps/stoka run build

FROM node:24-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production

COPY package.json package-lock.json ./
COPY packages/shared/package.json ./packages/shared/package.json
COPY apps/stoka/package.json ./apps/stoka/package.json
RUN npm ci --omit=dev --workspace ./apps/stoka

COPY --from=build /app/packages/shared/dist ./packages/shared/dist
COPY --from=build /app/apps/stoka/dist ./apps/stoka/dist
COPY --from=build /app/apps/stoka/drizzle ./apps/stoka/drizzle
COPY --from=build /app/apps/stoka/server ./apps/stoka/server
COPY --from=build /app/apps/stoka/tsconfig*.json ./apps/stoka/

WORKDIR /app/apps/stoka
EXPOSE 3000
CMD ["sh", "-c", "npm run db:migrate && npm run db:seed && npm run start:server"]

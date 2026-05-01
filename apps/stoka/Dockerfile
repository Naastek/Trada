FROM node:24-slim AS build
WORKDIR /app
ARG VITE_API_BASE_PATH=/stoka/api
ENV VITE_API_BASE_PATH=$VITE_API_BASE_PATH
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM node:24-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production
COPY package*.json ./
RUN npm ci --omit=dev
COPY --from=build /app/dist ./dist
COPY --from=build /app/drizzle ./drizzle
COPY --from=build /app/server ./server
COPY --from=build /app/tsconfig*.json ./
EXPOSE 3000
CMD ["sh", "-c", "npm run db:migrate && npm run db:seed && npm run start:server"]

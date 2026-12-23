# Two images from one build: `--target api` (with the dashboard) and `--target worker`.
FROM node:26-alpine AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json tsconfig.json ./
COPY packages/core/package.json packages/core/
COPY packages/sdk/package.json packages/sdk/
COPY packages/platform/package.json packages/platform/
COPY apps/api/package.json apps/api/
COPY apps/worker/package.json apps/worker/
COPY apps/web/package.json apps/web/
RUN npm ci --ignore-scripts
COPY packages packages
COPY apps apps
RUN npm run build && npm prune --omit=dev --ignore-scripts

FROM node:26-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules node_modules
COPY --from=build /app/packages packages
USER node

FROM runtime AS worker
COPY --from=build /app/apps/worker apps/worker
ENV WORKER_HEALTH_PORT=4118
CMD ["node", "apps/worker/dist/main.js"]

FROM runtime AS api
COPY --from=build /app/apps/api apps/api
COPY --from=build /app/apps/web/dist apps/web/dist
ENV HOST=0.0.0.0 PORT=4117 WEB_DIST=/app/apps/web/dist
EXPOSE 4117
CMD ["node", "apps/api/dist/main.js"]

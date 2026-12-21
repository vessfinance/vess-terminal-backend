# Build from the repo root:  docker build -f server/Dockerfile -t vess-server .
FROM node:22-alpine AS build
WORKDIR /app
COPY server/package.json server/package-lock.json ./
RUN npm ci
COPY server/tsconfig.json server/tsconfig.build.json ./
COPY server/src ./src
RUN npm run build && npm prune --omit=dev

FROM node:22-alpine
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000 CACHE_DIR=/app/.cache
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY server/package.json ./
RUN mkdir -p /app/.cache && chown node /app/.cache
VOLUME ["/app/.cache"]
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s CMD wget -qO- http://127.0.0.1:3000/ready >/dev/null || exit 1
CMD ["node", "--enable-source-maps", "dist/index.js"]

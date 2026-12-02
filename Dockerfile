# syntax=docker/dockerfile:1
# Knowledge Engine container for Cloud Run: Next.js standalone output on Node 22 slim, run as the non root `node` user
# on port 8080. Built by Cloud Build from scripts/deploy.sh. .dockerignore keeps env files, credentials, tests and
# scratch folders out of the build context, so they can never reach an image layer.

ARG NODE_IMAGE=node:22-slim

FROM ${NODE_IMAGE} AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

FROM ${NODE_IMAGE} AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npm run build

FROM ${NODE_IMAGE} AS run
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=8080 \
    HOSTNAME=0.0.0.0

# The traced server and the modules it needs (serverExternalPackages included), plus the static assets.
COPY --from=build /app/.next/standalone ./
COPY --from=build /app/.next/static ./.next/static
# Read from disk at run time with process.cwd(): the committed seed states and the sample documents.
COPY --from=build /app/seed/generated ./seed/generated
COPY --from=build /app/seed/sources ./seed/sources

# Application files stay owned by root and read only to the app; only the Next cache folder is writable.
RUN mkdir -p .next/cache && chown -R node:node .next/cache

USER node
EXPOSE 8080
CMD ["node", "server.js"]

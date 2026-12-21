# The ledger, with its console page, in one image.
#   docker build -f apps/ledger/Dockerfile -t apturo-ledger .        (from the repository root)
#   docker run -p 3100:3100 -e DATABASE_URL=postgres://… apturo-ledger
# Settings are environment variables: see apps/ledger/README.md.

FROM node:24-slim AS build
RUN npm install -g pnpm@12.4.2
WORKDIR /src
COPY . .
RUN pnpm install --frozen-lockfile --filter "@apturo-timing/ledger..." --filter "@apturo-timing/ledger-console..."
RUN pnpm --filter "@apturo-timing/ledger..." --filter "@apturo-timing/ledger-console..." run build
RUN pnpm --filter @apturo-timing/ledger deploy --prod /out \
 && cp -r apps/ledger-console/dist /out/console \
 && rm -f /out/pnpm-lock.yaml /out/pnpm-workspace.yaml

FROM node:24-slim
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3100 \
    LEDGER_CONSOLE_DIR=/app/console
WORKDIR /app
COPY --from=build --chown=node:node /out /app
USER node
EXPOSE 3100
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||3100)+'/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "dist/main.js"]

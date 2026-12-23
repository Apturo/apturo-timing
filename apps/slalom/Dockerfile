# The slalom app, with its run sheet page, in one image.
#   docker build -f apps/slalom/Dockerfile -t apturo-slalom .        (from the repository root)
#   docker run -p 3200:3200 -e DATABASE_URL=postgres://… -e LEDGER_URL=https://… apturo-slalom
# Settings are environment variables: see apps/slalom/README.md.

FROM node:24-slim AS build
RUN npm install -g pnpm@12.4.2
WORKDIR /src
COPY . .
RUN pnpm install --frozen-lockfile --filter "@apturo-timing/slalom..." --filter "@apturo-timing/slalom-web..."
RUN pnpm --filter "@apturo-timing/slalom..." --filter "@apturo-timing/slalom-web..." run build
RUN pnpm --filter @apturo-timing/slalom deploy --prod /out \
 && cp -r apps/slalom-web/dist /out/web \
 && rm -f /out/pnpm-lock.yaml /out/pnpm-workspace.yaml

FROM node:24-slim
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3200 \
    SLALOM_WEB_DIR=/app/web
WORKDIR /app
COPY --from=build --chown=node:node /out /app
USER node
EXPOSE 3200
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||3200)+'/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "dist/main.js"]

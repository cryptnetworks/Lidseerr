# Both digests are multi-platform image indexes. Build on the target platform.
FROM node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 AS packages
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
# Check the tarball against the reviewed registry integrity before executing it.
RUN npm pack pnpm@11.25.0 --ignore-scripts --silent \
 && node -e "require('node:assert/strict').equal(require('node:crypto').hash('sha512',require('node:fs').readFileSync('pnpm-11.25.0.tgz'),'base64'),'XN6SW08HX3Jetx+64YpC/+eEUkeJ8ZthxzHLhyHsKKruFg4BqNWvT+2ypCzb8wDv4j2zVrDUoXtNY+EfirfJVg==')" \
 && npm install --global --offline --ignore-scripts --no-audit --no-fund ./pnpm-11.25.0.tgz \
 && test "pnpm@$(pnpm --version)" = "$(node -p 'require("./package.json").packageManager')"

FROM packages AS production
# The browser dependencies are already compiled into dist by the build stage.
RUN pnpm install --frozen-lockfile --ignore-scripts --prod --config.node-linker=hoisted \
 && rm -rf node_modules/@fontsource-variable node_modules/@heroicons node_modules/react \
           node_modules/react-dom node_modules/scheduler node_modules/.bin node_modules/.pnpm \
           node_modules/.modules.yaml node_modules/.pnpm-workspace-state-v1.json

FROM packages AS build
RUN pnpm install --frozen-lockfile --ignore-scripts
COPY index.html tsconfig.json vite.config.mts ./
COPY web/ ./web/
COPY public/ ./public/
COPY shared/*.mts ./shared/
COPY server/*.mts ./server/
COPY probes/lidarr/match.mts ./probes/lidarr/
RUN --network=none rm -f server/*.test.mts \
 && pnpm build \
 && install -d -m 0700 /volume/data

FROM gcr.io/distroless/nodejs24-debian13:nonroot@sha256:5fdb66b60fd1637afb585b529db7d4a3c58df77d6deecae93e6fb918844497fe
ENV PATH=/nodejs/bin:$PATH NODE_ENV=production LIDSEERR_DATA=/data
WORKDIR /app
COPY --from=production /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/server ./server
COPY --from=build /app/shared ./shared
COPY --from=build /app/probes/lidarr/match.mts ./probes/lidarr/
COPY LICENSE package.json ./
COPY --from=build --chown=65532:65532 /volume/ /
USER 65532:65532
ENTRYPOINT []
CMD ["node", "server/server.mts"]
HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=3 \
 CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||5056)+'/ready',{redirect:'error',signal:AbortSignal.timeout(3000)}).then(async r=>{if(!r.ok||!(await r.json()).ready)process.exit(1)}).catch(()=>process.exit(1))"]

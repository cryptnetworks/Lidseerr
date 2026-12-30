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

# Use the official musl build of Node. Install its runtime libraries into an
# empty root using Alpine's signing keys. Preserve the complete apk database.
FROM node:24-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f AS runtime
RUN mkdir -p /runtime/etc/apk /runtime/usr/local/bin \
 && cp -RL /etc/apk/keys /runtime/etc/apk/ \
 && echo 'https://dl-cdn.alpinelinux.org/alpine/v3.25/main' > /runtime/etc/apk/repositories \
 && apk --root /runtime --no-cache add --initdb --no-scripts \
      musl=1.2.6-r9 libstdc++=15.2.0-r9 libgcc=15.2.0-r9 libatomic=15.2.0-r9 \
      ca-certificates-bundle=20261020-r0 \
 && cp -L /etc/alpine-release /etc/os-release /runtime/etc/ \
 && cp /usr/local/bin/node /runtime/usr/local/bin/ \
 && echo 'lidseerr:x:65532:65532:Lidseerr:/data:/sbin/nologin' > /runtime/etc/passwd \
 && echo 'lidseerr:x:65532:' > /runtime/etc/group \
 && test -s /runtime/lib/apk/db/installed \
 && test -s /runtime/etc/ssl/certs/ca-certificates.crt

FROM scratch
LABEL org.opencontainers.image.source="https://github.com/cryptnetworks/Lidseerr" \
      org.opencontainers.image.title="Lidseerr" \
      org.opencontainers.image.licenses="MIT"
COPY --from=runtime /runtime/ /
ENV PATH=/usr/local/bin NODE_VERSION=24.24.0 NODE_ENV=production LIDSEERR_DATA=/data \
    SSL_CERT_FILE=/etc/ssl/certs/ca-certificates.crt
WORKDIR /app
COPY --from=production /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/server ./server
COPY --from=build /app/shared ./shared
COPY --from=build /app/probes/lidarr/match.mts ./probes/lidarr/
COPY LICENSE package.json ./
COPY --from=build --chown=65532:65532 /volume/ /
USER 65532:65532
RUN --network=none ["/usr/local/bin/node", "-e", "require('node:assert/strict').equal(process.versions.node,process.env.NODE_VERSION);require('node:sqlite')"]
CMD ["node", "server/server.mts"]
HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=3 \
 CMD ["node", "-e", "const port=process.env.PORT||5056;const host=new URL(process.env.PUBLIC_ORIGIN||'http://127.0.0.1:'+port).host;require('node:http').get({hostname:'127.0.0.1',port,path:'/ready',headers:{host},signal:AbortSignal.timeout(3000)},r=>{let b='';r.on('data',c=>b+=c).on('end',()=>process.exit(r.statusCode===200&&JSON.parse(b).ready===true?0:1))}).on('error',()=>process.exit(1))"]

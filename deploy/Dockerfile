# syntax=docker/dockerfile:1.7
# Image produksi NgajiGaes. Konteks build = akar repositori:
#   docker build -f deploy/Dockerfile --target web    -t ngajigaes-web:staging .
#   docker build -f deploy/Dockerfile --target worker -t ngajigaes-worker:staging .
#   docker build -f deploy/Dockerfile --target ops    -t ngajigaes-ops:staging .
# Satu image `worker` dipakai tiga proses worker (utama, CRM, WooWa) dan migrasi. Image `ops` menambah pg_dump 16, age dan rclone.
#
# Build di belakang proksi yang menyadap TLS (mis. sesi cloud): beri CA lewat rahasia build, bukan lewat COPY:
#   docker build --network host --secret id=extra_ca,src=/path/ca.crt \
#     --build-arg HTTPS_PROXY=http://127.0.0.1:PORT ...
# Di VPS biasa tidak perlu argumen tambahan itu.

ARG NODE_IMAGE=node:22-bookworm-slim
ARG POSTGRES_IMAGE=postgres:16-bookworm
ARG RCLONE_IMAGE=rclone/rclone:1.68
ARG GO_IMAGE=golang:1.24-bookworm
ARG AGE_VERSION=v1.2.1

# ---------- deps: seluruh dependensi (untuk build) ----------
FROM ${NODE_IMAGE} AS deps
WORKDIR /app
COPY app/package.json app/package-lock.json ./
RUN --mount=type=secret,id=extra_ca,required=false \
    if [ -s /run/secrets/extra_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/extra_ca; fi; \
    npm ci --no-audit --no-fund

# ---------- deps-prod: hanya dependensi produksi; tsx (devDependency di lockfile) dipasang terpisah di /opt/tsx pada versi lockfile ----------
FROM ${NODE_IMAGE} AS deps-prod
WORKDIR /app
COPY app/package.json app/package-lock.json ./
RUN --mount=type=secret,id=extra_ca,required=false \
    if [ -s /run/secrets/extra_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/extra_ca; fi; \
    npm ci --omit=dev --no-audit --no-fund \
 && TSX_VERSION="$(node -p "require('./package-lock.json').packages['node_modules/tsx'].version")" \
 && npm install --prefix /opt/tsx --omit=dev --no-audit --no-fund "tsx@${TSX_VERSION}" \
 && npm cache clean --force

# ---------- build: Next.js standalone ----------
FROM ${NODE_IMAGE} AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1 NG_STANDALONE=1
COPY --from=deps /app/node_modules ./node_modules
COPY app/ ./
RUN npm run build

# ---------- web: server Next standalone, pengguna non-root ----------
FROM ${NODE_IMAGE} AS web
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3100 HOSTNAME=0.0.0.0
WORKDIR /srv/app
COPY --from=build --chown=node:node /app/.next/standalone ./
COPY --from=build --chown=node:node /app/.next/static ./.next/static
COPY --from=build --chown=node:node /app/public ./public
USER node
EXPOSE 3100
# 200 untuk ok dan degraded (migrasi tertunda muncul lewat alarm, bukan kontainer tidak sehat); 503 bila DB tak terbaca.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3100/api/v1/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server.js"]

# ---------- worker: tsx + sumber (src, workers, scripts, db). Perintah ditentukan compose. ----------
FROM ${NODE_IMAGE} AS worker
ENV NODE_ENV=production
WORKDIR /srv/app
COPY --from=deps-prod --chown=node:node /app/node_modules ./node_modules
COPY --from=deps-prod /opt/tsx /opt/tsx
ENV PATH="/opt/tsx/node_modules/.bin:${PATH}"
COPY --chown=node:node app/package.json app/package-lock.json app/tsconfig.json ./
COPY --chown=node:node app/src ./src
COPY --chown=node:node app/workers ./workers
COPY --chown=node:node app/scripts ./scripts
COPY --chown=node:node app/db ./db
COPY --chown=node:node app/tests/fixtures ./tests/fixtures
# Skrip uji/seed menulis .pgdata (sandi benih, URL beban); dibuat dapat ditulis oleh pengguna non-root.
RUN mkdir -p .pgdata && chown node:node .pgdata
USER node
CMD ["npm", "run", "worker"]

# ---------- ops: backup/restore/verifikasi/uji beban. pg_dump 16 (sama dengan server), age, rclone. ----------
# age dibangun dari sumber resmi pada versi tetap (tidak lewat apt; paket Debian tertinggal dan butuh mirror apt).
FROM ${GO_IMAGE} AS age-bin
ARG AGE_VERSION
RUN --mount=type=secret,id=extra_ca,required=false \
    if [ -s /run/secrets/extra_ca ]; then export SSL_CERT_FILE=/run/secrets/extra_ca; fi; \
    GOBIN=/out CGO_ENABLED=0 go install -trimpath "filippo.io/age/cmd/...@${AGE_VERSION}"

FROM ${RCLONE_IMAGE} AS rclone-bin

FROM ${POSTGRES_IMAGE} AS ops
ENV NODE_ENV=production
# Node + npm dari image resmi Node (glibc/Debian bookworm yang sama dengan basis PostgreSQL).
COPY --from=node:22-bookworm-slim /usr/local/bin/node /usr/local/bin/node
COPY --from=node:22-bookworm-slim /usr/local/lib/node_modules /usr/local/lib/node_modules
COPY --from=rclone-bin /usr/local/bin/rclone /usr/local/bin/rclone
# Basis PostgreSQL tidak membawa sertifikat CA sistem; rclone (Go) membutuhkannya untuk TLS ke penyimpanan luar VPS.
COPY --from=rclone-bin /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
COPY --from=age-bin /out/age /out/age-keygen /usr/local/bin/
RUN set -eux; \
    ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm; \
    ln -s ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx; \
    useradd --uid 1000 --create-home --shell /bin/bash ngajigaes; \
    mkdir -p /backup /restore /srv/app/.pgdata; chown -R ngajigaes:ngajigaes /backup /restore /srv/app
WORKDIR /srv/app
COPY --from=deps-prod --chown=ngajigaes:ngajigaes /app/node_modules ./node_modules
COPY --from=deps-prod /opt/tsx /opt/tsx
COPY --chown=ngajigaes:ngajigaes app/package.json app/package-lock.json app/tsconfig.json ./
COPY --chown=ngajigaes:ngajigaes app/src ./src
COPY --chown=ngajigaes:ngajigaes app/workers ./workers
COPY --chown=ngajigaes:ngajigaes app/scripts ./scripts
COPY --chown=ngajigaes:ngajigaes app/db ./db
COPY --chown=ngajigaes:ngajigaes app/tests/fixtures ./tests/fixtures
COPY --chown=ngajigaes:ngajigaes deploy/scripts /srv/deploy-scripts
RUN chmod 0755 /srv/deploy-scripts/*.sh
ENV PATH="/srv/deploy-scripts:/opt/tsx/node_modules/.bin:${PATH}"
USER ngajigaes
ENTRYPOINT []
CMD ["bash"]

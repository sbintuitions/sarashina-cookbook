# syntax=docker/dockerfile:1

# 既存の Grafana では、このステージの npm ci && npm run build を実行する。
FROM node:24-bookworm-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530 AS frontend
WORKDIR /build
COPY package.json package-lock.json ./
RUN npm ci
COPY build ./build
COPY src ./src
RUN npm run build

# 既存の Grafana では、対象 OS/architecture の backend binary を dist/ へ作る。
FROM golang:1.26-bookworm@sha256:ea47ee45f1284d60f9cc09cb2c3bb4f508c256b640bd8bb30342ff13d1adcb52 AS backend
WORKDIR /build
COPY go.mod go.sum Magefile.go ./
RUN go mod download
COPY pkg ./pkg
COPY src/plugin.json ./src/plugin.json
COPY --from=frontend /build/dist ./dist
ARG TARGETARCH
RUN case "${TARGETARCH}" in \
      amd64) target=build:linux ;; \
      arm64) target=build:linuxARM64 ;; \
      *) echo "unsupported TARGETARCH: ${TARGETARCH}" >&2; exit 1 ;; \
    esac && \
    go run github.com/magefile/mage@v1.17.2 -v "${target}"

FROM grafana/grafana:12.3.3@sha256:9e1e77ade304069aee3196e9a4f210830e96e80ce9a2640891eccc324b152faf
ENV GF_PLUGINS_ALLOW_LOADING_UNSIGNED_PLUGINS=sbintuitions-monitor-app
# data volumeに隠されないpathへ配置し、entrypointが既存plugin pathへlinkを張る。
COPY --chown=472:0 --from=backend /build/dist/ /usr/share/grafana/plugins/sbintuitions-monitor-app/
COPY deploy/docker-entrypoint.sh /usr/local/bin/sarashina-monitor-entrypoint
ENTRYPOINT ["/usr/local/bin/sarashina-monitor-entrypoint"]

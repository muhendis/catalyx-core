# Same Dockerfile for K3s and OpenShift: non-root, works with any UID.
FROM docker.io/library/node:22-slim AS build
WORKDIR /src
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM docker.io/nginxinc/nginx-unprivileged:1-alpine
ARG APP_VERSION=0.1.0
ARG GIT_COMMIT=unknown
LABEL org.opencontainers.image.title="catalyx-web" \
      org.opencontainers.image.version="${APP_VERSION}" \
      org.opencontainers.image.revision="${GIT_COMMIT}"
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /src/dist /usr/share/nginx/html
# /config.json comes at runtime from the ConfigMap catalyx-web-config (mounted by the chart).
USER 101:0
EXPOSE 8080

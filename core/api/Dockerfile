# Same Dockerfile for K3s and OpenShift: non-root, numeric UID, works with any UID.
FROM docker.io/library/rust:1-slim-trixie AS build
WORKDIR /src

# Cache dependencies separately from application code.
COPY Cargo.toml Cargo.lock ./
RUN mkdir src && echo 'fn main() {}' > src/main.rs \
    && cargo build --release --locked \
    && rm -rf src

COPY src ./src
# sqlx::migrate! embeds the schema at compile time (src/workspaces/store.rs).
COPY migrations ./migrations
ARG APP_VERSION=0.1.0
ARG GIT_COMMIT=unknown
ENV APP_VERSION=${APP_VERSION} GIT_COMMIT=${GIT_COMMIT}
RUN touch src/main.rs && cargo build --release --locked

FROM gcr.io/distroless/cc-debian13:nonroot
ARG APP_VERSION=0.1.0
ARG GIT_COMMIT=unknown
LABEL org.opencontainers.image.title="catalyx-api" \
      org.opencontainers.image.version="${APP_VERSION}" \
      org.opencontainers.image.revision="${GIT_COMMIT}"
COPY --from=build /src/target/release/catalyx-api /usr/local/bin/catalyx-api
# The sample service behind the gateway (D44), run from the same image as catalyx-hello.
COPY --from=build /src/target/release/catalyx-hello /usr/local/bin/catalyx-hello
USER 65532:0
EXPOSE 8080 8081
ENTRYPOINT ["/usr/local/bin/catalyx-api"]

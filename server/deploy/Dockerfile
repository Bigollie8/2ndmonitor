# Build from server/:  docker build -f deploy/Dockerfile -t hub-marketplace .
FROM rust:1-slim-bookworm AS build
WORKDIR /src
# The bundled SQLite is C.
RUN apt-get update && apt-get install -y --no-install-recommends gcc libc6-dev && rm -rf /var/lib/apt/lists/*
COPY Cargo.toml Cargo.lock ./
COPY src ./src
RUN cargo build --release --locked

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --system --uid 10001 --create-home --home-dir /data hub
COPY --from=build /src/target/release/hub-marketplace /usr/local/bin/hub-marketplace
USER hub
# 0.0.0.0 inside the container only; compose.yaml publishes it on loopback.
ENV SERVER_DATA_DIR=/data BIND_ADDR=0.0.0.0 PORT=8787
VOLUME /data
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD curl -fsS http://127.0.0.1:8787/health || exit 1
CMD ["hub-marketplace"]

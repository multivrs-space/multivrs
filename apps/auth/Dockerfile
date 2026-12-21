# syntax=docker/dockerfile:1.7
# Built from the repo root, where the Rust workspace and its lockfile are:
#   docker build --platform linux/amd64 -f apps/auth/Dockerfile .
FROM rust:1.96-slim-bookworm AS build
WORKDIR /src

COPY Cargo.toml Cargo.lock ./
COPY apps/auth apps/auth
# The other crates aren't sent here, so this build's workspace is Auth alone.
RUN sed -i -E '/^  "(apps|packages)\//{/"apps\/auth"/!d;}' Cargo.toml

# The caches stay on the builder, so a rebuild compiles only what changed.
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/src/target \
    cargo build --release -p multivrs-auth \
    && cp target/release/multivrs-auth /usr/local/bin/multivrs-auth

FROM debian:bookworm-slim
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates \
  && rm -rf /var/lib/apt/lists/* \
  && useradd --system --uid 10001 --no-create-home auth

# So the service can check it's really talking to our Postgres server.
ADD --chmod=644 https://truststore.pki.rds.amazonaws.com/us-east-1/us-east-1-bundle.pem /etc/ssl/postgres-ca.pem
COPY --from=build /usr/local/bin/multivrs-auth /usr/local/bin/multivrs-auth

USER auth
EXPOSE 4400
CMD ["multivrs-auth"]

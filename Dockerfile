FROM python:3.13-slim-bookworm AS base

FROM base AS build
COPY --from=ghcr.io/astral-sh/uv:0.13.4@sha256:9f130421e930bfbdc563c00740466603f8723158e90297d07957c2294640262b /uv /bin/uv
WORKDIR /app
COPY pyproject.toml uv.lock README.md LICENSE ./
COPY oxtagger/ oxtagger/
COPY extension/ extension/
RUN uv sync --locked --no-dev --no-editable --no-cache

FROM base
COPY --from=build /app/.venv /app/.venv
ENV PATH="/app/.venv/bin:$PATH" OXTAGGER_DATA_DIR=/data PYTHONDONTWRITEBYTECODE=1
RUN install -d -o 10001 -g 10001 -m 700 /data
USER 10001:10001
WORKDIR /data
ENTRYPOINT ["0xtagger"]
CMD ["serve", "--host", "0.0.0.0"]

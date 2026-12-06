# Build context: project root (the backend reads ../data).
#   docker build -f backend/Dockerfile .
FROM python:3.13-slim

COPY --from=ghcr.io/astral-sh/uv:0.9 /uv /usr/local/bin/uv

ENV UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    UV_PYTHON_DOWNLOADS=never \
    PYTHONUNBUFFERED=1 \
    ARYKNET_DATA_DIR=/srv/data \
    PATH="/srv/backend/.venv/bin:$PATH"

RUN useradd --system --no-create-home --uid 10001 aryknet

WORKDIR /srv/backend

# Dependencies first: this layer is cached until pyproject/uv.lock change.
COPY backend/pyproject.toml backend/uv.lock ./
RUN uv sync --frozen --no-dev

COPY backend/app ./app
COPY data /srv/data

USER aryknet
EXPOSE 8000

CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]

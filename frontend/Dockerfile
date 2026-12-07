# Build context: project root (vite alias @data -> ../data).
#   docker build -f frontend/Dockerfile .
FROM node:22-alpine@sha256:4e5e4d771c83a7427bf92fa7706b43a3bb0e0374ff2583319a4af2e46e05e694 AS build
WORKDIR /app/frontend

COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci

# vite.config.ts resolves @data to ../data, so the layout must match the repo.
COPY data /app/data
COPY frontend/ ./
# Backend address baked into the bundle (empty: the photo check goes straight to manual estimation).
ARG VITE_API_URL=""
ENV VITE_API_URL=$VITE_API_URL
RUN npm run build

# Unprivileged nginx: master and workers run as uid 101, listen on 8080.
FROM nginxinc/nginx-unprivileged:alpine@sha256:b5047b9b76845eac124358373c6852377c52e4b05834a47647e955dd91cb8f1e
# The same VITE_API_URL opens the API origin in the CSP connect-src (rendered once, at build time:
# the container runs with a read-only root, so nothing can be rendered at start).
ARG VITE_API_URL=""
COPY --chown=101:0 frontend/nginx.conf /tmp/nginx.conf.template
RUN set -eu; \
    origin=$(printf '%s' "$VITE_API_URL" | sed -E 's#^(https?://[^/?\#]+).*#\1#'); \
    if [ -n "$VITE_API_URL" ] && ! printf '%s' "$origin" | grep -Eq '^https?://[][A-Za-z0-9.:-]+$'; then \
        echo "VITE_API_URL must be http(s)://host[:port][/path]" >&2; exit 1; fi; \
    export CSP_CONNECT_EXTRA="${origin:+ $origin}"; \
    envsubst '${CSP_CONNECT_EXTRA}' < /tmp/nginx.conf.template > /etc/nginx/conf.d/default.conf; \
    rm /tmp/nginx.conf.template; nginx -t
COPY --from=build /app/frontend/dist /usr/share/nginx/html
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO /dev/null http://127.0.0.1:8080/ || exit 1

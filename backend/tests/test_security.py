"""Security regression tests (Reze, stage 1 audit 2026-12-06).

Complements test_api.py; nothing here repeats its CORS, range or stub checks.
Tests marked xfail(strict=True) document open findings (SEC-xx in the audit report): they turn
into a failure as soon as the fix lands, so the marker must be removed together with the fix.
"""

from __future__ import annotations

import json
import re
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.main import MAX_BODY_BYTES, app

PROJECT = Path(__file__).resolve().parents[2]
SKIP_DIRS = {"node_modules", ".venv", "dist", ".cache", "__pycache__", ".pytest_cache", ".git", "coverage",
             "test-results", "playwright-report"}
TEXT_SUFFIXES = {".py", ".ts", ".tsx", ".js", ".mjs", ".json", ".geojson", ".md", ".toml", ".yml", ".yaml",
                 ".conf", ".css", ".html", ".svg", ".lock", ".txt", ".example", ""}

# Assembled from parts so this file does not match its own patterns.
SECRET_PATTERNS = [
    re.compile("sk-" + r"ant-[A-Za-z0-9_\-]{8,}"),
    re.compile("AK" + r"IA[0-9A-Z]{16}"),
    re.compile("gh" + r"[pousr]_[A-Za-z0-9]{30,}"),
    re.compile("github" + r"_pat_[A-Za-z0-9_]{20,}"),
    re.compile("xox" + r"[abprs]-[A-Za-z0-9\-]{10,}"),
    re.compile("-----BEGIN " + r"[A-Z ]*PRIVATE KEY-----"),
]
VALID = {"rain_mm_h": 35, "duration_min": 30, "clog": {}}


@pytest.fixture(scope="module")
def client():
    with TestClient(app) as c:
        yield c


def _project_files():
    for path in PROJECT.rglob("*"):
        if path.is_file() and not SKIP_DIRS.intersection(path.relative_to(PROJECT).parts):
            if path.suffix in TEXT_SUFFIXES or path.name.startswith("."):
                yield path


def _chunks(payload: bytes, size: int = 16 * 1024):
    for i in range(0, len(payload), size):
        yield payload[i : i + size]


# ------------------------------------------------------------------ secrets and private data


def test_no_secret_patterns_in_project_files():
    hits = []
    for path in _project_files():
        text = path.read_text(encoding="utf-8", errors="ignore")
        for pattern in SECRET_PATTERNS:
            if pattern.search(text):
                hits.append(f"{path.relative_to(PROJECT)}: {pattern.pattern[:12]}…")
    assert not hits, hits


def test_env_example_has_no_values():
    for line in (PROJECT / ".env.example").read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if line and not line.startswith("#"):
            key, _, value = line.partition("=")
            assert value.strip() == "", f"{key} must stay empty in .env.example"


def test_frontend_never_references_server_secrets():
    src = PROJECT / "frontend" / "src"
    for path in src.rglob("*"):
        if path.suffix in {".ts", ".tsx"}:
            text = path.read_text(encoding="utf-8")
            assert "ANTHROPIC" not in text, path
            for name in re.findall(r"VITE_[A-Z0-9_]+", text):
                assert not re.search(r"KEY|SECRET|TOKEN|PASSWORD", name), f"{path}: {name} would ship in the bundle"


def test_gitignore_excludes_env_files():
    rules = (PROJECT / ".gitignore").read_text(encoding="utf-8").splitlines()
    assert ".env" in rules and ".env.*" in rules and "!.env.example" in rules


# ------------------------------------------------------------------ request limits


def test_cross_site_simple_request_is_not_executed(client):
    # text/plain is a CORS "simple" request: the browser sends it without a preflight.
    r = client.post("/simulate", content=json.dumps(VALID), headers={"Content-Type": "text/plain"})
    assert r.status_code == 422


@pytest.mark.xfail(strict=True, reason="SEC-02: the body limit trusts Content-Length; chunked bodies bypass it")
def test_body_limit_applies_to_chunked_requests(client):
    big = json.dumps({**VALID, "clog": {f"edge_{i:06d}": 0.5 for i in range(20000)}}).encode()
    assert len(big) > 4 * MAX_BODY_BYTES
    r = client.post("/simulate", content=_chunks(big), headers={"Content-Type": "application/json"})
    assert r.status_code == 413


@pytest.mark.xfail(strict=True, reason="SEC-02: 422 echoes the whole offending input back")
def test_validation_error_does_not_reflect_large_input(client):
    r = client.post("/simulate", json={**VALID, "pad": "x" * 60_000})
    assert r.status_code == 422
    assert len(r.content) < 4096


@pytest.mark.parametrize("path", ["/analyze-photo", "/chat"])
def test_stubs_ignore_large_chunked_body(client, path):
    r = client.post(path, content=_chunks(b"\0" * (4 * MAX_BODY_BYTES)),
                    headers={"Content-Type": "application/octet-stream"})
    assert r.status_code == 501
    assert r.json()["stage"] == 2


# ------------------------------------------------------------------ infrastructure config


def test_ci_has_read_only_token_and_no_pull_request_target():
    ci = (PROJECT / ".github" / "workflows" / "ci.yml").read_text(encoding="utf-8")
    assert re.search(r"^permissions:\s*\n\s+contents:\s*read\s*$", ci, re.M)
    assert "pull_request_target" not in ci
    assert "secrets." not in ci


def test_backend_container_is_not_root():
    dockerfile = (PROJECT / "backend" / "Dockerfile").read_text(encoding="utf-8")
    users = re.findall(r"^USER\s+(\S+)", dockerfile, re.M)
    assert users and users[-1] not in {"root", "0"}


@pytest.mark.xfail(strict=True, reason="SEC-04: frontend image runs the nginx master as root")
def test_frontend_container_is_not_root():
    dockerfile = (PROJECT / "frontend" / "Dockerfile").read_text(encoding="utf-8")
    final_stage = dockerfile.split("FROM ")[-1]
    assert "nginx-unprivileged" in final_stage or re.search(r"^USER\s+(?!root|0)\S+", final_stage, re.M)


@pytest.mark.xfail(strict=True, reason="SEC-01/SEC-03: nginx sends no security headers and serves .mjs as octet-stream")
def test_nginx_security_headers_and_mjs_type():
    conf = (PROJECT / "frontend" / "nginx.conf").read_text(encoding="utf-8")
    for header in ("Content-Security-Policy", "X-Content-Type-Options", "Referrer-Policy"):
        assert header in conf, header
    assert "frame-ancestors" in conf
    assert "server_tokens off" in conf
    assert re.search(r"mjs", conf), "module worker needs a JavaScript MIME type"


@pytest.mark.xfail(strict=True, reason="SEC-05: .dockerignore rules match only the root .env")
def test_dockerignore_covers_nested_env_files():
    rules = (PROJECT / ".dockerignore").read_text(encoding="utf-8").splitlines()
    assert "**/.env" in rules and "**/.env.*" in rules

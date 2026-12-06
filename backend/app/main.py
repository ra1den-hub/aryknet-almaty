"""ArykNet HTTP API (architecture §7). Routes and validation only; the model lives in graph_engine.

Run: cd backend && uv run uvicorn app.main:app --port 8000
"""

from __future__ import annotations

import json
import math
import os
from contextlib import asynccontextmanager
from functools import lru_cache
from typing import Any

from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from . import graph_engine as ge
from .paths import GRAPH_FILE, PARAMS_FILE, SCENARIOS_FILE
from .schemas import GraphStateResponse, HealthResponse, SimulateRequest, SimulateResponse, StageTwoStub

# Stage 1 site runs on Vite dev server; nothing else may call the API from a browser.
CORS_ORIGINS = ["http://localhost:5173", "http://127.0.0.1:5173"]
MAX_BODY_BYTES = 64 * 1024
# A 422 echoes at most this much of the request back (SEC-02: no reflection of large inputs).
MAX_ERRORS = 10
MAX_ECHO_CHARS = 100
MAX_LOC_CHARS = 64
TOO_LARGE = "request body too large"


def docs_enabled(value: str | None) -> bool:
    """ARYKNET_DOCS: unset/1/true -> /docs, /redoc and /openapi.json are served; 0/false -> they are not (SEC-08)."""
    flag = (value if value is not None else "1").strip().lower()
    if flag in {"1", "true", "yes", "on"}:
        return True
    if flag in {"0", "false", "no", "off"}:
        return False
    raise ValueError(f"ARYKNET_DOCS must be 0 or 1, got {value!r}")


DOCS = docs_enabled(os.environ.get("ARYKNET_DOCS"))


class BodyLimit:
    """Pure ASGI request body limit (SEC-02).

    Content-Length above the limit is rejected before the app runs. Bodies without it (chunked) are
    counted as they arrive: once more than max_bytes have been received, the receive() call made by
    the route raises HTTPException(413), which FastAPI re-raises and the exception middleware turns
    into a 413 response. Routes that never read the body (stage 2 stubs) are unaffected.
    """

    def __init__(self, app: ASGIApp, max_bytes: int) -> None:
        self.app = app
        self.max_bytes = max_bytes

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        for name, value in scope.get("headers", []):
            if name == b"content-length":
                if not value.isdigit() or int(value) > self.max_bytes:
                    await JSONResponse(status_code=413, content={"detail": TOO_LARGE})(scope, receive, send)
                    return
        received = 0

        async def limited_receive() -> Message:
            nonlocal received
            message = await receive()
            if message["type"] == "http.request":
                received += len(message.get("body", b""))
                if received > self.max_bytes:
                    raise HTTPException(status_code=413, detail=TOO_LARGE)
            return message

        await self.app(scope, limited_receive, send)


class _State:
    def __init__(self) -> None:
        self.graph_json: dict[str, Any] = json.loads(GRAPH_FILE.read_text(encoding="utf-8"))
        self.params: dict[str, Any] = json.loads(PARAMS_FILE.read_text(encoding="utf-8"))
        self.scenarios: list[dict[str, Any]] = json.loads(SCENARIOS_FILE.read_text(encoding="utf-8"))
        self.graph = ge.load_graph(self.graph_json)


@lru_cache(maxsize=1)
def state() -> _State:
    """Graph, parameters and scenarios are read once; the server keeps no other state."""
    return _State()


@asynccontextmanager
async def lifespan(_: FastAPI):
    state()  # fail fast on broken data files
    yield


app = FastAPI(
    lifespan=lifespan,
    title="ArykNet Almaty API",
    version=ge.MODEL_VERSION,
    description="Stateless steady-state model of the aryk network (not AI). Stage 2 endpoints are stubs.",
    docs_url="/docs" if DOCS else None,
    redoc_url="/redoc" if DOCS else None,
    openapi_url="/openapi.json" if DOCS else None,
)
# Added first, so it runs inside CORS and the header middleware: a 413 still carries their headers.
app.add_middleware(BodyLimit, max_bytes=MAX_BODY_BYTES)
app.add_middleware(
    CORSMiddleware,
    allow_origins=CORS_ORIGINS,
    allow_methods=["GET", "POST"],
    allow_headers=["Content-Type"],
    allow_credentials=False,
)


@app.middleware("http")
async def security_headers(request: Request, call_next):
    response = await call_next(request)
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("Cache-Control", "no-store")
    return response


def _json_safe(value: Any) -> Any:
    """Echoed request values must stay valid JSON (NaN/Infinity are not)."""
    if isinstance(value, float):
        return value if math.isfinite(value) else str(value)
    if isinstance(value, dict):
        return {str(k): _json_safe(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [_json_safe(v) for v in value]
    if value is None or isinstance(value, (str, int, bool)):
        return value
    return str(value)


def _clip(text: str, limit: int) -> str:
    return text if len(text) <= limit else text[:limit] + "…"


def _echo_input(value: Any) -> Any:
    """The offending value, as is if short; otherwise its JSON text cut to MAX_ECHO_CHARS (a string)."""
    safe = _json_safe(value)
    text = safe if isinstance(safe, str) else json.dumps(safe, ensure_ascii=False)
    return safe if len(text) <= MAX_ECHO_CHARS else _clip(text, MAX_ECHO_CHARS)


@app.exception_handler(RequestValidationError)
async def validation_handler(_: Request, exc: RequestValidationError) -> JSONResponse:
    # At most MAX_ERRORS entries; long dict keys in loc and long inputs are cut, so a 64 KB body
    # cannot produce a response larger than a few KB.
    errors = [
        {"type": e.get("type", "value_error"),
         "loc": [_clip(p, MAX_LOC_CHARS) if isinstance(p, str) else p for p in e.get("loc", [])],
         "msg": _clip(str(e.get("msg", "")), 200),
         "input": _echo_input(e.get("input"))}
        for e in exc.errors()[:MAX_ERRORS]
    ]
    return JSONResponse(status_code=422, content={"detail": errors})


def _validation_error(loc: list[Any], msg: str, value: Any) -> JSONResponse:
    return JSONResponse(
        status_code=422,
        content={"detail": [{"type": "value_error", "loc": loc, "msg": msg, "input": value}]},
    )


@app.get("/health", response_model=HealthResponse)
def health() -> dict[str, Any]:
    st = state()
    return {"status": "ok", "model_version": ge.MODEL_VERSION, "area": st.graph.meta.get("area", "")}


@app.get("/graph-state", response_model=GraphStateResponse)
def graph_state() -> dict[str, Any]:
    st = state()
    return {"graph": st.graph_json, "params": st.params, "scenarios": st.scenarios}


@app.post("/simulate", response_model=SimulateResponse, responses={422: {"description": "Invalid input"}})
def simulate(body: SimulateRequest):
    st = state()
    for eid in body.clog:
        if eid not in st.graph.aryks:
            return _validation_error(["body", "clog", eid], "unknown edge id", eid)
    inp = {"rain_mm_h": body.rain_mm_h, "duration_min": body.duration_min, "clog": dict(body.clog)}
    try:
        return ge.run(st.graph, st.params, inp)
    except ge.EngineInputError as exc:  # defensive: pydantic already enforces the ranges
        raise RequestValidationError([{"type": "value_error", "loc": ["body"], "msg": str(exc)}]) from exc


# Stage 2 stubs: they never read the request body and store nothing.
@app.post("/analyze-photo", status_code=501, response_model=StageTwoStub)
def analyze_photo() -> JSONResponse:
    # TODO stage 2: YOLO detects clogging on a (face/plate-blurred) photo -> k_clog for an aryk.
    return JSONResponse(status_code=501, content={"detail": "TODO этап 2: YOLO → k_clog", "stage": 2})


@app.post("/chat", status_code=501, response_model=StageTwoStub)
def chat() -> JSONResponse:
    # TODO stage 2: Claude API with tool use (set_clog, run_simulation, get_flood_zones) executed by
    # graph_engine. The key comes only from the ANTHROPIC_API_KEY environment variable, never from code.
    return JSONResponse(status_code=501, content={"detail": "TODO этап 2: Claude tool use", "stage": 2})

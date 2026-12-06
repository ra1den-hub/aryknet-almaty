"""ArykNet HTTP API (architecture §7). Routes and validation only; the model lives in graph_engine.

Run: cd backend && uv run uvicorn app.main:app --port 8000
"""

from __future__ import annotations

import json
import math
from contextlib import asynccontextmanager
from functools import lru_cache
from typing import Any

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from . import graph_engine as ge
from .paths import GRAPH_FILE, PARAMS_FILE, SCENARIOS_FILE
from .schemas import GraphStateResponse, HealthResponse, SimulateRequest, SimulateResponse, StageTwoStub

# Stage 1 site runs on Vite dev server; nothing else may call the API from a browser.
CORS_ORIGINS = ["http://localhost:5173", "http://127.0.0.1:5173"]
MAX_BODY_BYTES = 64 * 1024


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
)
app.add_middleware(
    CORSMiddleware,
    allow_origins=CORS_ORIGINS,
    allow_methods=["GET", "POST"],
    allow_headers=["Content-Type"],
    allow_credentials=False,
)


@app.middleware("http")
async def limits_and_headers(request: Request, call_next):
    length = request.headers.get("content-length")
    if length is not None and (not length.isdigit() or int(length) > MAX_BODY_BYTES):
        return JSONResponse(status_code=413, content={"detail": "request body too large"})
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


@app.exception_handler(RequestValidationError)
async def validation_handler(_: Request, exc: RequestValidationError) -> JSONResponse:
    errors = [
        {"type": e.get("type", "value_error"), "loc": list(e.get("loc", [])), "msg": e.get("msg", ""),
         "input": _json_safe(e.get("input"))}
        for e in exc.errors()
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

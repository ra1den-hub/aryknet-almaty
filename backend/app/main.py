"""ArykNet HTTP API (architecture §7). Routes and validation only; the model lives in graph_engine.

Run: cd backend && uv run uvicorn app.main:app --port 8000
"""

from __future__ import annotations

import asyncio
import json
import logging
import math
import os
from contextlib import asynccontextmanager
from functools import lru_cache
from typing import Any
from urllib.parse import urlsplit

from fastapi import Depends, FastAPI, HTTPException, Query, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from starlette.concurrency import run_in_threadpool
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from . import chat_ai, photo_ai
from . import graph_engine as ge
from .multipart_mem import FieldSpec, FormError, FormTooLarge, read_form
from .paths import (
    GRAPH_NAME,
    PARAMS_FILE,
    SCENARIOS_NAME,
    area_file,
    area_ids,
    areas_registry,
    default_area,
    is_built,
)
from .photo import build_response
from .photo_image import MAX_PHOTO_BYTES, UnsupportedImage, validate_and_sanitize
from .privacy import PrivacyUnavailable
from .photo_limits import PhotoLimiter, _count_from_env
from .photo_rules import ArykIndex, locate_in_areas
from .signals import MAX_SIGNALS, SIGNAL_TTL_S, SignalStore
from .schemas import (
    CHAT_MAX_CHARS,
    ChatRequest,
    ChatResponse,
    GraphStateResponse,
    HealthResponse,
    PhotoAnalysisResponse,
    SignalsResponse,
    SimulateRequest,
    SimulateResponse,
)

# The site runs on the Vite dev server (5173); vite preview (4173) is used by the e2e tests. A deployment sets
# its own list in ARYKNET_CORS_ORIGINS; nothing else may call the API from a browser.
DEFAULT_CORS_ORIGINS = ["http://localhost:5173", "http://127.0.0.1:5173", "http://localhost:4173"]
_DEFAULT_PORTS = {"http": 80, "https": 443}


def _origin(item: str) -> str:
    """One origin exactly as a browser sends it: scheme://host[:port], lowercase, no default port."""
    try:
        parts = urlsplit(item)
        port = parts.port
    except ValueError:
        raise ValueError(f"ARYKNET_CORS_ORIGINS: {item!r} is not an origin") from None
    scheme = parts.scheme.lower()
    if (scheme not in _DEFAULT_PORTS or not parts.hostname or parts.username is not None
            or parts.password is not None or parts.path or parts.query or parts.fragment or "*" in item):
        raise ValueError(f"ARYKNET_CORS_ORIGINS: {item!r} must look like https://host[:port] "
                         "(no path, trailing slash or wildcard)")
    host = parts.hostname.lower()
    host = f"[{host}]" if ":" in host else host
    return f"{scheme}://{host}" if port in (None, _DEFAULT_PORTS[scheme]) else f"{scheme}://{host}:{port}"


def cors_origins(value: str | None) -> list[str]:
    """ARYKNET_CORS_ORIGINS: comma-separated origins; unset/empty -> the local dev list (SEC-08).

    Used both by the CORS middleware and by the Origin check of /analyze-photo. A malformed entry fails the
    start rather than silently allowing or blocking the site.
    """
    if value is None or not value.strip():
        return list(DEFAULT_CORS_ORIGINS)
    origins: list[str] = []
    for item in value.split(","):
        if item.strip() and (origin := _origin(item.strip())) not in origins:
            origins.append(origin)
    if not origins:
        raise ValueError(f"ARYKNET_CORS_ORIGINS has no origins: {value!r}")
    return origins


CORS_ORIGINS = cors_origins(os.environ.get("ARYKNET_CORS_ORIGINS"))
MAX_BODY_BYTES = 64 * 1024
PHOTO_PATH = "/analyze-photo"
# The photo itself may be MAX_PHOTO_BYTES (8 MiB); the rest is room for the multipart envelope and fields.
PHOTO_MAX_BODY_BYTES = MAX_PHOTO_BYTES + 64 * 1024
PHOTO_TOO_LARGE = "photo_too_large"
# The whole multipart body must arrive within this many seconds (SEC-02: a slow client would otherwise hold
# an upload slot and its buffer indefinitely). 8 MiB in 20 s needs ~3.4 Mbit/s; the frontend sends <= 8 MiB.
UPLOAD_TIMEOUT_S = 20.0
PHOTO_FIELDS = {
    "photo": FieldSpec(MAX_PHOTO_BYTES, is_file=True),
    "lat": FieldSpec(32),
    "lon": FieldSpec(32),
    "consent": FieldSpec(16),
    "lang": FieldSpec(32),
    "share": FieldSpec(16),
}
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

# Photo analysis outcomes (status, model, tokens, request id; never the photo or the model's text) go to
# stderr next to uvicorn's own log: uvicorn configures only its own loggers.
_photo_log = logging.getLogger("aryknet")
if not _photo_log.handlers:
    _handler = logging.StreamHandler()
    _handler.setFormatter(logging.Formatter("%(levelname)s:     %(name)s: %(message)s"))
    _photo_log.addHandler(_handler)
    _photo_log.setLevel(logging.INFO)


class BodyLimit:
    """Pure ASGI request body limit (SEC-02).

    path_limits gives single routes their own (limit, 413 detail) instead of max_bytes: /analyze-photo
    takes a photo of up to 8 MiB while every other route stays at 64 KB.

    Content-Length above the limit is rejected before the app runs. Bodies without it (chunked) are
    counted as they arrive: once more than max_bytes have been received, the receive() call made by
    the route raises HTTPException(413), which FastAPI re-raises and the exception middleware turns
    into a 413 response. Routes that never read the body (stage 2 stubs) are unaffected.
    """

    def __init__(self, app: ASGIApp, max_bytes: int, path_limits: dict[str, tuple[int, str]] | None = None) -> None:
        self.app = app
        self.max_bytes = max_bytes
        self.path_limits = dict(path_limits or {})

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        max_bytes, detail = self.path_limits.get(scope.get("path", ""), (self.max_bytes, TOO_LARGE))
        for name, value in scope.get("headers", []):
            if name == b"content-length":
                if not value.isdigit() or int(value) > max_bytes:
                    await JSONResponse(status_code=413, content={"detail": detail})(scope, receive, send)
                    return
        received = 0

        async def limited_receive() -> Message:
            nonlocal received
            message = await receive()
            if message["type"] == "http.request":
                received += len(message.get("body", b""))
                if received > max_bytes:
                    raise HTTPException(status_code=413, detail=detail)
            return message

        await self.app(scope, limited_receive, send)


class _Area:
    """One built area: its graph, scenarios and aryk index (architecture §18.3)."""

    def __init__(self, area_id: str) -> None:
        self.id = area_id
        # Both files are required once the area is built: a missing scenarios.json is an error.
        self.graph_json: dict[str, Any] = json.loads(area_file(area_id, GRAPH_NAME).read_text(encoding="utf-8"))
        self.scenarios: list[dict[str, Any]] = json.loads(
            area_file(area_id, SCENARIOS_NAME).read_text(encoding="utf-8"))
        self.graph = ge.load_graph(self.graph_json)
        self.aryk_index = ArykIndex(self.graph_json)


class _State:
    def __init__(self) -> None:
        self.params: dict[str, Any] = json.loads(PARAMS_FILE.read_text(encoding="utf-8"))
        # areas.json order is kept: it is the photo attachment priority (pilot first).
        self.areas: dict[str, _Area] = {a: _Area(a) for a in area_ids() if is_built(a)}
        self.default = default_area()
        if self.default not in self.areas:
            raise RuntimeError(f"default area {self.default!r} is not built (no {GRAPH_NAME})")

    def area(self, area_id: str | None = None) -> _Area:
        return self.areas[area_id or self.default]

    def locate(self, lat: float, lon: float) -> dict[str, Any]:
        """Photo point -> nearest aryk among all built areas (areas.json order breaks ties, §18.7)."""
        return locate_in_areas([(a.id, a.aryk_index) for a in self.areas.values()], lat, lon)


@lru_cache(maxsize=1)
def state() -> _State:
    """Areas, parameters and scenarios are read once; the server keeps no other state."""
    return _State()


@asynccontextmanager
async def lifespan(_: FastAPI):
    state()  # fail fast on broken data files
    yield


app = FastAPI(
    lifespan=lifespan,
    title="ArykNet Almaty API",
    version=ge.MODEL_VERSION,
    description="Stateless steady-state model of the aryk network. /analyze-photo uses Claude only to recognise a photo; /chat is Claude with tools over the same model.",
    docs_url="/docs" if DOCS else None,
    redoc_url="/redoc" if DOCS else None,
    openapi_url="/openapi.json" if DOCS else None,
)
# Added first, so it runs inside CORS and the header middleware: a 413 still carries their headers.
app.add_middleware(BodyLimit, max_bytes=MAX_BODY_BYTES,
                   path_limits={PHOTO_PATH: (PHOTO_MAX_BODY_BYTES, PHOTO_TOO_LARGE)})
app.add_middleware(
    CORSMiddleware,
    allow_origins=CORS_ORIGINS,
    allow_methods=["GET", "POST"],
    allow_headers=["Content-Type"],
    expose_headers=["Retry-After"],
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


def _unknown_area(loc: list[Any], value: str) -> JSONResponse:
    # The id is echoed only after the length/pattern checks of AreaId (at most 32 safe characters).
    return _validation_error(loc, f"unknown area; one of: {', '.join(state().areas)}", value)


@app.get("/health", response_model=HealthResponse)
def health() -> dict[str, Any]:
    st = state()
    return {"status": "ok", "model_version": ge.MODEL_VERSION, "area": st.default, "areas": list(st.areas)}


@app.get("/graph-state", response_model=GraphStateResponse, responses={422: {"description": "Unknown area"}})
def graph_state(
    area: str | None = Query(default=None, min_length=1, max_length=32, pattern=r"^[a-z][a-z0-9_]*$",
                             description="built area id; default: the default area"),
):
    st = state()
    if area is not None and area not in st.areas:
        return _unknown_area(["query", "area"], area)
    data = st.area(area)
    return {"graph": data.graph_json, "params": st.params, "scenarios": data.scenarios}


@app.post("/simulate", response_model=SimulateResponse, responses={422: {"description": "Invalid input"}})
def simulate(body: SimulateRequest):
    st = state()
    if body.area is not None and body.area not in st.areas:
        return _unknown_area(["body", "area"], body.area)
    area = st.area(body.area)
    for eid in body.clog:
        if eid not in area.graph.aryks:
            return _validation_error(["body", "clog", eid], "unknown edge id", eid)
    inp = {"rain_mm_h": body.rain_mm_h, "duration_min": body.duration_min, "clog": dict(body.clog)}
    try:
        return ge.run(area.graph, st.params, inp)
    except ge.EngineInputError as exc:  # defensive: pydantic already enforces the ranges
        raise RequestValidationError([{"type": "value_error", "loc": ["body"], "msg": str(exc)}]) from exc


# ------------------------------------------------------------------ POST /analyze-photo (stage 2)

# Reads ARYKNET_PHOTO_DAILY_LIMIT and ARYKNET_PHOTO_DAILY_PER_IP at import: a bad value fails the start.
photo_limiter = PhotoLimiter()
# Live resident marks (GET /signals): filled by /analyze-photo only with share="true" and a point.
signal_store = SignalStore()


def get_photo_analyzer() -> photo_ai.PhotoAnalyzer | None:
    """Claude analyzer, or None without a key (ANTHROPIC_API_KEY, else ARYKNET_ANTHROPIC_API_KEY).

    Tests override this dependency with a mock.
    """
    return photo_ai.default_analyzer()


def _detail(status: int, detail: str, retry_after: int | None = None) -> JSONResponse:
    headers = {"Retry-After": str(retry_after)} if retry_after is not None else None
    return JSONResponse(status_code=status, content={"detail": detail}, headers=headers)


def _clip_echo(data: bytes) -> str:
    return _clip(data.decode("utf-8", "replace"), MAX_ECHO_CHARS)


def _parse_coord(raw: bytes, name: str, low: float, high: float) -> float | JSONResponse:
    text = raw.decode("utf-8", "replace").strip()
    try:
        value = float(text)
    except ValueError:
        return _validation_error(["body", name], "must be a number", _clip_echo(raw))
    if not math.isfinite(value) or not low <= value <= high:
        return _validation_error(["body", name], f"must be between {low:g} and {high:g}", _clip_echo(raw))
    return value


@app.post(
    PHOTO_PATH,
    response_model=PhotoAnalysisResponse,
    responses={
        403: {"description": "Origin header present but not allowed (CSRF guard)"},
        408: {"description": "upload_timeout: the body did not arrive within 20 s"},
        413: {"description": "photo over 8 MiB: {\"detail\": \"photo_too_large\"}"},
        415: {"description": "not a JPEG/PNG/WebP image: {\"detail\": \"unsupported_image\"}"},
        422: {"description": "no consent, bad coordinates, missing photo or malformed form"},
        429: {"description": "rate_limited | busy (uploads or analyses) | daily_limit_reached, with Retry-After"},
        502: {"description": "photo_ai_upstream_error | photo_ai_refused | photo_ai_bad_output"},
        503: {"description": "photo_ai_unavailable: neither ANTHROPIC_API_KEY nor ARYKNET_ANTHROPIC_API_KEY is set"},
    },
)
async def analyze_photo(
    request: Request,
    analyzer: photo_ai.PhotoAnalyzer | None = Depends(get_photo_analyzer),
):
    """multipart/form-data: photo (JPEG/PNG/WebP, <= 8 MiB), lat and lon (optional), consent="true",
    lang ("ru" | "kk", optional, default "ru": the language of `explanation`).

    The photo stays in memory: it is never written to disk or logged. Claude sees only a re-encoded JPEG
    without EXIF, at most 1568 px on the long side. The verdict is computed by the server.
    """
    origin = request.headers.get("origin")
    if origin is not None and origin not in CORS_ORIGINS:
        # multipart is a CORS "simple" request: without this a foreign page could spend our budget.
        return _detail(403, "origin_not_allowed")
    if analyzer is None:
        return _detail(503, "photo_ai_unavailable")
    ip = request.client.host if request.client else "unknown"
    wait = photo_limiter.hit_ip(ip)
    if wait:
        return _detail(429, "rate_limited", wait)

    if not photo_limiter.enter_upload():
        return _detail(429, "busy", 5)
    try:
        async with asyncio.timeout(UPLOAD_TIMEOUT_S):
            form = await read_form(request.stream(), request.headers.get("content-type"), PHOTO_FIELDS,
                                   PHOTO_MAX_BODY_BYTES)
    except TimeoutError:
        return _detail(408, "upload_timeout")
    except FormTooLarge:
        return _detail(413, PHOTO_TOO_LARGE)
    except FormError as exc:
        return _validation_error(["body"], str(exc), None)
    finally:
        photo_limiter.leave_upload()

    consent = form.get("consent")
    if consent is None or bytes(consent.data) != b"true":
        return _validation_error(["body", "consent"], 'consent must be "true"',
                                 None if consent is None else _clip_echo(bytes(consent.data)))
    photo = form.get("photo")
    if photo is None:
        return _validation_error(["body", "photo"], "field required", None)
    lat_part, lon_part = form.get("lat"), form.get("lon")
    lat_raw = bytes(lat_part.data).strip() if lat_part else b""
    lon_raw = bytes(lon_part.data).strip() if lon_part else b""
    coords: tuple[float, float] | None = None
    if lat_raw or lon_raw:
        if not (lat_raw and lon_raw):
            return _validation_error(["body", "lat" if not lat_raw else "lon"], "lat and lon go together", None)
        lat = _parse_coord(lat_raw, "lat", -90, 90)
        if isinstance(lat, JSONResponse):
            return lat
        lon = _parse_coord(lon_raw, "lon", -180, 180)
        if isinstance(lon, JSONResponse):
            return lon
        coords = (lat, lon)
    lang_part = form.get("lang")
    lang: photo_ai.Lang = photo_ai.DEFAULT_LANG
    if lang_part is not None:
        value = bytes(lang_part.data).decode("utf-8", "replace")
        if value not in photo_ai.LANGS:
            return _validation_error(["body", "lang"], 'lang must be "ru" or "kk"', _clip_echo(bytes(lang_part.data)))
        lang = value  # type: ignore[assignment]  # narrowed by the check above
    share_part = form.get("share")
    share = False
    if share_part is not None:
        value = bytes(share_part.data)
        if value not in (b"true", b"false"):
            return _validation_error(["body", "share"], 'share must be "true" or "false"', _clip_echo(value))
        share = value == b"true"

    if not photo_limiter.enter():
        return _detail(429, "busy", 5)
    try:
        raw = bytes(photo.data)
        photo.data.clear()
        try:
            sanitized = await run_in_threadpool(validate_and_sanitize, raw)
        except UnsupportedImage:
            return _detail(415, "unsupported_image")
        except PrivacyUnavailable:
            _photo_log.error("photo refused: face/plate detector unavailable")
            return _detail(503, "photo_privacy_unavailable")
        finally:
            del raw
        if not photo_limiter.take_daily(ip):
            return _detail(429, "daily_limit_reached", photo_limiter.seconds_to_utc_midnight())
        try:
            ai = await analyzer.analyze(sanitized.jpeg, lang)
        except photo_ai.PhotoAIError as exc:
            return _detail(502, exc.code)
    finally:
        photo_limiter.leave()

    location = state().locate(*coords) if coords else None
    response = build_response(ai, location, faces_blurred=sanitized.faces_blurred,
                              plates_blurred=sanitized.plates_blurred)
    # Only with the user's tick and a point; the photo and the exact point are not kept (signals.py).
    if share and coords and location is not None:
        response["shared"] = signal_store.add(coords[0], coords[1], response["verdict"],
                                              location.get("area") if location.get("in_area") else None, ip)
    return response


# ------------------------------------------------------------------ GET /signals (live resident marks)

# Reading is cheap, but the page polls it: 12 a minute per client covers several open tabs at 30-60 s.
SIGNALS_PER_MINUTE = 12
signals_limiter = PhotoLimiter(per_minute=SIGNALS_PER_MINUTE, daily_limit=0, daily_per_ip=0)


@app.get(
    "/signals",
    response_model=SignalsResponse,
    responses={
        403: {"description": "Origin header present but not allowed"},
        429: {"description": "rate_limited, with Retry-After"},
    },
)
def signals(request: Request):
    """Marks residents chose to share after a photo check: a ~50 m cell, the verdict, the area and the age.
    Never the photo, the exact point or who sent it. A mark lives 10 minutes; at most 200."""
    origin = request.headers.get("origin")
    if origin is not None and origin not in CORS_ORIGINS:
        return _detail(403, "origin_not_allowed")
    ip = request.client.host if request.client else "unknown"
    wait = signals_limiter.hit_ip(ip)
    if wait:
        return _detail(429, "rate_limited", wait)
    return {"signals": signal_store.live()[:MAX_SIGNALS], "ttl_s": int(SIGNAL_TTL_S)}


# ------------------------------------------------------------------ POST /chat (stage 2)

CHAT_DEFAULT_DAILY_LIMIT = 300
CHAT_DEFAULT_DAILY_PER_IP = 40
# Its own budget, separate from the photo one: ARYKNET_CHAT_DAILY_LIMIT / ARYKNET_CHAT_DAILY_PER_IP (0 = off).
chat_limiter = PhotoLimiter(
    daily_limit=_count_from_env("ARYKNET_CHAT_DAILY_LIMIT", os.environ.get("ARYKNET_CHAT_DAILY_LIMIT"),
                                CHAT_DEFAULT_DAILY_LIMIT),
    daily_per_ip=_count_from_env("ARYKNET_CHAT_DAILY_PER_IP", os.environ.get("ARYKNET_CHAT_DAILY_PER_IP"),
                                 CHAT_DEFAULT_DAILY_PER_IP),
)


def get_chat_assistant() -> chat_ai.ChatAssistant | None:
    """Claude assistant, or None without a key. Tests override this dependency with a fake."""
    return chat_ai.default_assistant()


def _area_view(area_id: str, lang: str) -> chat_ai.AreaView:
    st = state()
    area = st.area(area_id)
    meta = areas_registry()["areas"].get(area_id, {})
    title = (meta.get("title_short_kk") or meta.get("title_kk")) if lang == "kk" else None
    title = title or meta.get("title_short_ru") or meta.get("title_ru") or area_id
    return chat_ai.AreaView(id=area_id, title=title, graph=area.graph, params=st.params,
                            graph_json=area.graph_json)


@app.post(
    "/chat",
    response_model=ChatResponse,
    responses={
        403: {"description": "Origin header present but not allowed"},
        422: {"description": "invalid dialogue or scenario"},
        429: {"description": "rate_limited | busy | daily_limit_reached, with Retry-After"},
        502: {"description": "chat_ai_upstream_error | chat_ai_refused | chat_ai_bad_output"},
        503: {"description": "chat_ai_unavailable: no Claude key on the server"},
    },
)
async def chat(
    body: ChatRequest,
    request: Request,
    assistant: chat_ai.ChatAssistant | None = Depends(get_chat_assistant),
):
    """«Спросить ArykNet»: Claude answers about the map, changing the scenario only through tools that run the
    same graph model as /simulate. Stateless: the client sends the dialogue and its scenario, the answer
    carries the scenario to show. Nothing from the dialogue is stored or logged."""
    origin = request.headers.get("origin")
    if origin is not None and origin not in CORS_ORIGINS:
        return _detail(403, "origin_not_allowed")
    st = state()
    if body.area is not None and body.area not in st.areas:
        return _unknown_area(["body", "area"], body.area)
    if body.messages[-1].role != "user":
        return _validation_error(["body", "messages", len(body.messages) - 1, "role"],
                                 "the last message must be from the user", body.messages[-1].role)
    for i, m in enumerate(body.messages):
        if m.role == "user" and len(m.content) > CHAT_MAX_CHARS:
            return _validation_error(["body", "messages", i, "content"],
                                     f"at most {CHAT_MAX_CHARS} characters", None)
    area_id = body.area or st.default
    graph = st.area(area_id).graph
    for eid in body.scenario.clog:
        if eid not in graph.aryks:
            return _validation_error(["body", "scenario", "clog", eid], "unknown edge id", eid)
    if assistant is None:
        return _detail(503, "chat_ai_unavailable")
    ip = request.client.host if request.client else "unknown"
    wait = chat_limiter.hit_ip(ip)
    if wait:
        return _detail(429, "rate_limited", wait)
    if not chat_limiter.enter():
        return _detail(429, "busy", 5)
    try:
        if not chat_limiter.take_daily(ip):
            return _detail(429, "daily_limit_reached", chat_limiter.seconds_to_utc_midnight())
        scenario = chat_ai.Scenario(body.scenario.rain_mm_h, body.scenario.duration_min, dict(body.scenario.clog))
        try:
            result = await assistant.answer(_area_view(area_id, body.lang),
                                            [m.model_dump() for m in body.messages], scenario, body.lang)
        except chat_ai.ChatError as exc:
            return _detail(502, exc.code)
    finally:
        chat_limiter.leave()
    return {
        "reply": result.reply,
        "scenario": result.scenario,
        "scenario_changed": result.scenario != scenario.as_dict(),
        "area": area_id,
        "tools_used": result.tools_used,
        "model": result.model,
        "source": "ai",
    }

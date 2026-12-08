"""Pydantic models of the HTTP contract (architecture §6.3, §7).

The same contract exists in frontend/src/engine/types.ts; both are tied together by
docs/architecture.md and data/fixtures/engine_golden.json.
"""

from __future__ import annotations

from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field

RAIN_MAX_MM_H = 200
DURATION_MIN_MIN = 1
DURATION_MAX_MIN = 1440

# strict=True: JSON numbers only. Integers are still accepted (the frontend may send 35), while
# booleans and numeric strings ("30", true) are rejected with 422 instead of being coerced (SEC-09).
Rain = Annotated[float, Field(ge=0, le=RAIN_MAX_MM_H, allow_inf_nan=False, strict=True)]
Duration = Annotated[float, Field(ge=DURATION_MIN_MIN, le=DURATION_MAX_MIN, allow_inf_nan=False, strict=True)]
Clog = Annotated[float, Field(ge=0, le=1, allow_inf_nan=False, strict=True)]
EdgeId = Annotated[str, Field(min_length=1, max_length=64)]
# An area id as data/areas.json spells them. The value is checked against the loaded areas and never
# becomes part of a file path (architecture §18.7).
AreaId = Annotated[str, Field(min_length=1, max_length=32, pattern=r"^[a-z][a-z0-9_]*$", strict=True)]


class SimulateRequest(BaseModel):
    """POST /simulate body. Unknown fields are rejected (422)."""

    model_config = ConfigDict(extra="forbid")

    rain_mm_h: Rain = Field(description="Rain intensity, mm/h, 0..200")
    duration_min: Duration = Field(description="Rain duration, minutes, 1..1440")
    clog: dict[EdgeId, Clog] = Field(default_factory=dict, description="edge_id -> k_clog 0..1, overrides the graph")
    area: AreaId | None = Field(default=None,
                                description="built area id (GET /health `areas`); default: the default area")


class EdgeResult(BaseModel):
    flow_lps: float
    capacity_lps: float
    load: float
    k_clog: float


class NodeResult(BaseModel):
    q_local_lps: float
    aryk_in_lps: float
    surface_in_lps: float
    spill_lps: float
    surface_out_lps: float
    ponded_lps: float
    to_collector_lps: float


class SurfaceLink(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    from_: str = Field(alias="from", serialization_alias="from")
    to: str
    street_id: str | None
    flow_lps: float


class Zone(BaseModel):
    node_id: str
    lon: float
    lat: float
    label: str
    kind: Literal["sink", "outlet"]
    inflow_lps: float
    volume_m3: float
    level: Literal[1, 2, 3]


class Totals(BaseModel):
    runoff_m3: float
    to_collector_m3: float
    ponded_m3: float
    balance_error_lps: float


class CleanEdge(BaseModel):
    edge_id: str
    reduces_m3: float


class OverloadedEdge(BaseModel):
    edge_id: str
    load: float
    spill_lps: float


class Recommendation(BaseModel):
    node_id: str
    action: Literal["clean", "rebuild"]
    volume_m3: float
    volume_clean_m3: float
    clean_reduces_m3: float
    clean_edges: list[CleanEdge]
    overloaded_edges: list[OverloadedEdge]
    gap_nodes: list[str]


class SimulateInputEcho(BaseModel):
    rain_mm_h: float
    duration_min: float
    clog: dict[str, float]


class SimulateResponse(BaseModel):
    model_version: str
    input: SimulateInputEcho
    edges: dict[str, EdgeResult]
    nodes: dict[str, NodeResult]
    surface_links: list[SurfaceLink]
    zones: list[Zone]
    totals: Totals
    recommendations: list[Recommendation]


class HealthResponse(BaseModel):
    status: Literal["ok"]
    model_version: str
    area: str = Field(description="default area id")
    areas: list[str] = Field(description="built areas in data/areas.json order (= photo attachment priority)")


class GraphStateResponse(BaseModel):
    graph: dict[str, Any] = Field(description="data/areas/<area>/aryk_graph.geojson as is")
    params: dict[str, Any] = Field(description="data/model_params.json as is")
    scenarios: list[dict[str, Any]] = Field(description="data/areas/<area>/scenarios.json as is")



# ------------------------------------------------------------------ POST /analyze-photo (stage 2)


class PhotoLocation(BaseModel):
    area: str | None = Field(description="area whose aryk the photo is tied to; null outside every built area")
    in_area: bool = Field(description="true: inside the frame of a built area and within ~40 m of its aryk")
    in_pilot: bool = Field(deprecated=True,
                           description="deprecated, kept for one release: area == \"pilot\". Read `area`")
    edge_id: str | None = Field(description="nearest aryk of that area's graph when in_area, else null")
    street: str | None
    distance_m: float | None = Field(description="distance to that aryk polyline, metres, when in_area")


class PhotoPrivacy(BaseModel):
    faces_blurred: int = Field(ge=0, description="faces found and blurred on the server before Claude saw the photo")
    plates_blurred: int = Field(ge=0, description="licence plates found and blurred before Claude saw the photo")


class PhotoAnalysisResponse(BaseModel):
    is_aryk: bool
    verdict: Literal["clean", "flooded", "repair", "ok", "not_aryk"] = Field(
        description="main verdict computed by the server: flooded > repair > clean > ok; not_aryk")
    verdicts: list[Literal["clean", "flooded", "repair", "ok", "not_aryk"]] = Field(
        description="every verdict whose rule fired, in priority order")
    classes: list[Literal["leaves", "litter", "silt_water", "snow_ice", "construction", "broken_lining",
                          "culvert_inlet", "overflow"]]
    k_clog: float = Field(ge=0, le=1, description="blocked share of the channel cross-section; 0 if not an aryk")
    culvert_narrowed: bool = Field(description="a culvert inlet is visible and clearly narrowed (repair rule)")
    confidence: Literal["low", "medium", "high"]
    explanation: str = Field(max_length=240, description="one or two sentences in Russian, from the model")
    location: PhotoLocation | None = Field(description="null when lat/lon were not sent")
    privacy: PhotoPrivacy
    model: str = Field(description="model that answered (a server-side fallback model if Opus declined)")
    source: Literal["ai"]
    shared: bool = Field(default=False, description="share=\"true\" was sent with a point and an aryk verdict: "
                         "a coarse mark (no photo) is on GET /signals for 10 minutes")


# ------------------------------------------------------------------ GET /signals


class LiveSignal(BaseModel):
    lat: float = Field(description="latitude snapped to a ~50 m grid")
    lon: float = Field(description="longitude snapped to a ~50 m grid")
    verdict: Literal["clean", "flooded", "repair", "ok"]
    area: str | None = Field(description="built area the point is in, null outside them")
    age_s: int = Field(ge=0, description="seconds since the check")


class SignalsResponse(BaseModel):
    signals: list[LiveSignal] = Field(description="newest first, at most 200")
    ttl_s: int = Field(description="a mark disappears this many seconds after the check")


# ------------------------------------------------------------------ POST /chat (stage 2)

CHAT_MAX_MESSAGES = 20
CHAT_MAX_CHARS = 1000
CHAT_MAX_CLOGS = 200


class ChatMessage(BaseModel):
    model_config = ConfigDict(extra="forbid")

    role: Literal["user", "assistant"]
    content: Annotated[str, Field(min_length=1, max_length=CHAT_MAX_CHARS * 2)]


class ChatScenario(BaseModel):
    """The map state the question is about; the ranges are those of the map controls."""

    model_config = ConfigDict(extra="forbid")

    rain_mm_h: Annotated[float, Field(ge=0, le=80, allow_inf_nan=False, strict=True)]
    duration_min: Annotated[float, Field(ge=5, le=120, allow_inf_nan=False, strict=True)]
    clog: dict[EdgeId, Clog] = Field(default_factory=dict, max_length=CHAT_MAX_CLOGS)


class ChatRequest(BaseModel):
    """POST /chat body: the dialogue (last message from the user) and the current map scenario."""

    model_config = ConfigDict(extra="forbid")

    messages: list[ChatMessage] = Field(min_length=1, max_length=CHAT_MAX_MESSAGES)
    scenario: ChatScenario
    area: AreaId | None = None
    lang: Literal["ru", "kk"] = "ru"


class ChatResponse(BaseModel):
    reply: str = Field(description="the assistant's answer, plain text")
    scenario: SimulateInputEcho = Field(description="the scenario the answer talks about: the map applies it")
    scenario_changed: bool
    area: str
    tools_used: list[str]
    model: str
    source: Literal["ai"]

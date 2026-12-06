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


class SimulateRequest(BaseModel):
    """POST /simulate body. Unknown fields are rejected (422)."""

    model_config = ConfigDict(extra="forbid")

    rain_mm_h: Rain = Field(description="Rain intensity, mm/h, 0..200")
    duration_min: Duration = Field(description="Rain duration, minutes, 1..1440")
    clog: dict[EdgeId, Clog] = Field(default_factory=dict, description="edge_id -> k_clog 0..1, overrides the graph")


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
    area: str


class GraphStateResponse(BaseModel):
    graph: dict[str, Any] = Field(description="data/aryk_graph.geojson as is")
    params: dict[str, Any] = Field(description="data/model_params.json as is")
    scenarios: list[dict[str, Any]] = Field(description="data/scenarios.json as is")


class StageTwoStub(BaseModel):
    detail: str
    stage: Literal[2]

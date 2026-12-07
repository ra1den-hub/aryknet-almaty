"""Server-side rules for /analyze-photo: the verdict and the aryk the photo belongs to.

Claude only recognises what is in the photo (is_aryk, classes, k_clog, culvert_narrowed, confidence,
explanation). The verdict is computed here by fixed, documented rules (docs/model_card.md, "Фото").
"""

from __future__ import annotations

import math
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from typing import Any, Literal

# Must match data/photos/photos.json label_schema.classes (checked by a test).
PHOTO_CLASSES: tuple[str, ...] = (
    "leaves", "litter", "silt_water", "snow_ice", "construction", "broken_lining", "culvert_inlet", "overflow",
)
Verdict = Literal["flooded", "repair", "clean", "ok", "not_aryk"]
VERDICT_PRIORITY: tuple[Verdict, ...] = ("flooded", "repair", "clean", "ok")
CLEAN_K_CLOG = 0.3
REPAIR_CLASSES = frozenset({"broken_lining", "construction"})

# A photo is tied to an aryk only inside an area frame and this close to the aryk polyline.
ATTACH_MAX_M = 40.0
# Frames of neighbouring areas meet on a street axis (pilot | Almaly on Nazarbayev Ave) and are drawn a few
# metres apart; a point this close to a frame edge still counts as inside, so the axis has no gap.
FRAME_TOLERANCE_M = 10.0
EARTH_RADIUS_M = 6_371_008.8


def ordered_classes(classes: Iterable[str]) -> list[str]:
    """Known classes only, without repeats, in label_schema order."""
    wanted = set(classes)
    return [c for c in PHOTO_CLASSES if c in wanted]


def compute_verdicts(
    is_aryk: bool, classes: Iterable[str], k_clog: float | None, culvert_narrowed: bool,
) -> tuple[Verdict, list[Verdict]]:
    """(main verdict, every verdict that fired), ordered flooded > repair > clean > ok.

    - not an aryk                                                   -> not_aryk
    - overflow                                                      -> flooded
    - broken_lining or construction, or culvert_inlet that is clearly narrowed -> repair
    - k_clog >= 0.3                                                 -> clean
    - nothing above                                                 -> ok
    """
    if not is_aryk:
        return "not_aryk", ["not_aryk"]
    found = set(classes)
    fired: list[Verdict] = []
    if "overflow" in found:
        fired.append("flooded")
    if found & REPAIR_CLASSES or ("culvert_inlet" in found and culvert_narrowed):
        fired.append("repair")
    if k_clog is not None and k_clog >= CLEAN_K_CLOG:
        fired.append("clean")
    if not fired:
        fired.append("ok")
    return fired[0], fired


# ------------------------------------------------------------------ location


@dataclass(frozen=True)
class _Aryk:
    edge_id: str
    street: str | None
    points: tuple[tuple[float, float], ...]  # local metres


class ArykIndex:
    """Nearest-aryk lookup on one area graph (pilot 77 polylines, Almaly 1414: a linear scan is enough)."""

    def __init__(self, graph_json: dict[str, Any]) -> None:
        frame = graph_json["meta"]["frame"]
        self._lon0 = sum(p[0] for p in frame) / len(frame)
        self._lat0 = sum(p[1] for p in frame) / len(frame)
        self._kx = math.radians(1) * EARTH_RADIUS_M * math.cos(math.radians(self._lat0))
        self._ky = math.radians(1) * EARTH_RADIUS_M
        self._frame = tuple(self._xy(lon, lat) for lon, lat in frame)
        aryks = []
        for feature in graph_json["features"]:
            props = feature.get("properties", {})
            if props.get("kind") != "aryk" or feature["geometry"]["type"] != "LineString":
                continue
            pts = tuple(self._xy(lon, lat) for lon, lat in feature["geometry"]["coordinates"])
            aryks.append(_Aryk(edge_id=props["id"], street=props.get("street"), points=pts))
        self._aryks = tuple(sorted(aryks, key=lambda a: a.edge_id))  # deterministic ties

    def _xy(self, lon: float, lat: float) -> tuple[float, float]:
        return ((lon - self._lon0) * self._kx, (lat - self._lat0) * self._ky)

    def in_frame(self, lat: float, lon: float) -> bool:
        x, y = self._xy(lon, lat)
        inside = False
        poly = self._frame
        for i in range(len(poly)):
            (x1, y1), (x2, y2) = poly[i], poly[(i + 1) % len(poly)]
            if (y1 > y) != (y2 > y) and x < x1 + (y - y1) * (x2 - x1) / (y2 - y1):
                inside = not inside
        return inside

    def nearest(self, lat: float, lon: float) -> tuple[_Aryk, float]:
        p = self._xy(lon, lat)
        best: tuple[_Aryk, float] | None = None
        for aryk in self._aryks:
            d = min(_seg_dist(p, a, b) for a, b in zip(aryk.points, aryk.points[1:]))
            if best is None or d < best[1]:
                best = (aryk, d)
        assert best is not None, "graph has no aryks"
        return best

    def near_frame(self, lat: float, lon: float) -> bool:
        """Inside the frame or within FRAME_TOLERANCE_M of its edge."""
        if self.in_frame(lat, lon):
            return True
        p = self._xy(lon, lat)
        poly = self._frame
        return min(_seg_dist(p, poly[i], poly[(i + 1) % len(poly)]) for i in range(len(poly))) <= FRAME_TOLERANCE_M

    def attach(self, lat: float, lon: float) -> tuple[_Aryk, float] | None:
        """The aryk a photo at this point belongs to: in (or at) the frame and within ATTACH_MAX_M, else None."""
        if self.near_frame(lat, lon):
            aryk, dist = self.nearest(lat, lon)
            if dist <= ATTACH_MAX_M:
                return aryk, dist
        return None

    def locate(self, lat: float, lon: float) -> dict[str, Any]:
        """Stage-2 `location` of a single graph (kept for the pilot-only callers and tests)."""
        hit = self.attach(lat, lon)
        if hit is not None:
            return {"in_pilot": True, "edge_id": hit[0].edge_id, "street": hit[0].street,
                    "distance_m": round(hit[1], 1)}
        return {"in_pilot": False, "edge_id": None, "street": None, "distance_m": None}


def locate_in_areas(indexes: Sequence[tuple[str, ArykIndex]], lat: float, lon: float,
                    pilot_id: str = "pilot") -> dict[str, Any]:
    """The response `location` object (architecture §18.7).

    The nearest aryk among every built area within ATTACH_MAX_M (each area: inside its own frame).
    Distances are compared at the precision they are reported with (0.1 m); on a tie the area that
    comes first in data/areas.json wins (the pilot), e.g. on Nazarbayev Ave, shared by both graphs.
    `in_pilot` keeps its stage-2 meaning (area == pilot) for one release and is deprecated.
    """
    best: tuple[float, int, str, _Aryk] | None = None
    for rank, (area_id, index) in enumerate(indexes):
        hit = index.attach(lat, lon)
        if hit is None:
            continue
        cand = (round(hit[1], 1), rank, area_id, hit[0])
        if best is None or cand[:2] < best[:2]:
            best = cand
    if best is None:
        return {"area": None, "in_area": False, "in_pilot": False, "edge_id": None, "street": None,
                "distance_m": None}
    dist, _, area_id, aryk = best
    return {"area": area_id, "in_area": True, "in_pilot": area_id == pilot_id, "edge_id": aryk.edge_id,
            "street": aryk.street, "distance_m": dist}


def _seg_dist(p: tuple[float, float], a: tuple[float, float], b: tuple[float, float]) -> float:
    (px, py), (ax, ay), (bx, by) = p, a, b
    dx, dy = bx - ax, by - ay
    length2 = dx * dx + dy * dy
    t = 0.0 if length2 == 0 else max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / length2))
    return math.hypot(px - (ax + t * dx), py - (ay + t * dy))

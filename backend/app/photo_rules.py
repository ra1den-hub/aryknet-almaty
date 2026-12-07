"""Server-side rules for /analyze-photo: the verdict and the aryk the photo belongs to.

Claude only recognises what is in the photo (is_aryk, classes, k_clog, culvert_narrowed, confidence,
explanation). The verdict is computed here by fixed, documented rules (docs/model_card.md, "Фото").
"""

from __future__ import annotations

import math
from collections.abc import Iterable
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

# A photo is tied to an aryk only inside the pilot frame and this close to the aryk polyline.
ATTACH_MAX_M = 40.0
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
    """Nearest-aryk lookup on the pilot graph (77 polylines: a linear scan is enough)."""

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

    def locate(self, lat: float, lon: float) -> dict[str, Any]:
        """The response `location` object for a point."""
        if self.in_frame(lat, lon):
            aryk, dist = self.nearest(lat, lon)
            if dist <= ATTACH_MAX_M:
                return {"in_pilot": True, "edge_id": aryk.edge_id, "street": aryk.street,
                        "distance_m": round(dist, 1)}
        return {"in_pilot": False, "edge_id": None, "street": None, "distance_m": None}


def _seg_dist(p: tuple[float, float], a: tuple[float, float], b: tuple[float, float]) -> float:
    (px, py), (ax, ay), (bx, by) = p, a, b
    dx, dy = bx - ax, by - ay
    length2 = dx * dx + dy * dy
    t = 0.0 if length2 == 0 else max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / length2))
    return math.hypot(px - (ax + t * dx), py - (ay + t * dy))

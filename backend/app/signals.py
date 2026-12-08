"""Live resident signals: "someone checked an aryk here N minutes ago" (GET /signals).

After a successful /analyze-photo the user may tick "show my mark to others (without the photo)". Only then,
and only when the photo came with a point, the server keeps {lat, lon snapped to a ~50 m grid, verdict, area,
time} in this process's memory: never the photo, the explanation, the exact point, the IP or any id.

A mark lives SIGNAL_TTL_S (10 min); at most MAX_SIGNALS are kept (the oldest go first) and one client
(photo_limits.client_key) holds at most PER_CLIENT live marks, so one person cannot fill the map. The client
key is kept only next to its marks, for that cap, and is never returned. State resets on restart and is not
shared between workers, like the photo limits.
"""

from __future__ import annotations

import math
import threading
import time
from collections import deque
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

from .photo_limits import client_key

SIGNAL_TTL_S = 600.0
MAX_SIGNALS = 200
PER_CLIENT = 3
GRID_M = 50.0
_M_PER_DEG_LAT = 111_320.0
# "not_aryk" says nothing about an aryk: such a photo is never shared.
SHARED_VERDICTS = frozenset({"clean", "flooded", "repair", "ok"})


def snap(lat: float, lon: float, grid_m: float = GRID_M) -> tuple[float, float]:
    """The point moved to the centre of its ~grid_m cell: nearby photos share a cell, the exact spot is lost."""
    step_lat = grid_m / _M_PER_DEG_LAT
    s_lat = round(round(lat / step_lat) * step_lat, 6)
    # the column width follows the snapped latitude, so a snapped point snaps to itself
    step_lon = grid_m / (_M_PER_DEG_LAT * max(math.cos(math.radians(s_lat)), 1e-6))
    return (s_lat, round(round(lon / step_lon) * step_lon, 6))


@dataclass(frozen=True)
class Signal:
    lat: float
    lon: float
    verdict: str
    area: str | None
    at: float  # monotonic seconds
    owner: str  # client_key, never returned


class SignalStore:
    def __init__(self, ttl_s: float = SIGNAL_TTL_S, max_signals: int = MAX_SIGNALS, per_client: int = PER_CLIENT,
                 clock: Callable[[], float] = time.monotonic) -> None:
        self.ttl_s = ttl_s
        self.max_signals = max_signals
        self.per_client = per_client
        self._clock = clock
        self._lock = threading.Lock()
        self._items: deque[Signal] = deque()

    def reset(self) -> None:
        with self._lock:
            self._items.clear()

    def _expire(self, now: float) -> None:
        while self._items and now - self._items[0].at >= self.ttl_s:
            self._items.popleft()

    def add(self, lat: float, lon: float, verdict: str, area: str | None, ip: str) -> bool:
        """Keep one mark. False (nothing kept) for a verdict that is not shared or a non-finite point."""
        if verdict not in SHARED_VERDICTS or not (math.isfinite(lat) and math.isfinite(lon)):
            return False
        owner = client_key(ip)
        now = self._clock()
        s_lat, s_lon = snap(lat, lon)
        with self._lock:
            self._expire(now)
            mine = [s for s in self._items if s.owner == owner]
            # over the per-client cap: that client's oldest mark makes room
            if len(mine) >= self.per_client:
                self._items.remove(mine[0])
            self._items.append(Signal(s_lat, s_lon, verdict, area, now, owner))
            while len(self._items) > self.max_signals:
                self._items.popleft()
        return True

    def live(self) -> list[dict[str, Any]]:
        """Live marks, newest first: lat, lon, verdict, area and age in whole seconds."""
        now = self._clock()
        with self._lock:
            self._expire(now)
            items = list(self._items)
        return [{"lat": s.lat, "lon": s.lon, "verdict": s.verdict, "area": s.area,
                 "age_s": max(0, int(now - s.at))} for s in reversed(items)]

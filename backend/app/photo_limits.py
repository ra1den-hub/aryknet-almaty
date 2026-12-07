"""In-memory limits for /analyze-photo: per-IP rate, a daily budget of Claude calls, concurrent uploads
and concurrent analyses.

State lives in this process only: it resets on restart and is not shared between workers (run one
uvicorn worker, or move this to Redis before scaling out).
"""

from __future__ import annotations

import datetime as dt
import math
import os
import threading
import time
from collections import OrderedDict, deque
from collections.abc import Callable

PER_IP_PER_MINUTE = 10
WINDOW_S = 60.0
MAX_TRACKED_IPS = 10_000
DEFAULT_DAILY_LIMIT = 200
MAX_CONCURRENT = 4
# Bodies being read at once (SEC-02): each may hold up to 8 MiB in memory, and a slow client must not be
# able to open unlimited reads. Checked before the form is read; the analysis slots above come later.
MAX_UPLOADS = 8


def daily_limit_from_env(value: str | None) -> int:
    """ARYKNET_PHOTO_DAILY_LIMIT: unset/empty -> 200; an integer >= 0 (0 disables the endpoint)."""
    if value is None or not value.strip():
        return DEFAULT_DAILY_LIMIT
    try:
        limit = int(value.strip())
    except ValueError:
        raise ValueError(f"ARYKNET_PHOTO_DAILY_LIMIT must be an integer >= 0, got {value!r}") from None
    if limit < 0:
        raise ValueError(f"ARYKNET_PHOTO_DAILY_LIMIT must be an integer >= 0, got {value!r}")
    return limit


class PhotoLimiter:
    def __init__(
        self,
        per_minute: int = PER_IP_PER_MINUTE,
        daily_limit: int | None = None,
        max_concurrent: int = MAX_CONCURRENT,
        max_uploads: int = MAX_UPLOADS,
        clock: Callable[[], float] = time.monotonic,
        today: Callable[[], dt.date] = lambda: dt.datetime.now(dt.UTC).date(),
    ) -> None:
        self.per_minute = per_minute
        self.daily_limit = (daily_limit if daily_limit is not None
                            else daily_limit_from_env(os.environ.get("ARYKNET_PHOTO_DAILY_LIMIT")))
        self.max_concurrent = max_concurrent
        self.max_uploads = max_uploads
        self._clock = clock
        self._today = today
        self._lock = threading.Lock()
        self._hits: OrderedDict[str, deque[float]] = OrderedDict()
        self._day = today()
        self._used_today = 0
        self._in_flight = 0
        self._uploads = 0

    def reset(self) -> None:
        with self._lock:
            self._hits.clear()
            self._day = self._today()
            self._used_today = 0
            self._in_flight = 0
            self._uploads = 0

    def hit_ip(self, ip: str) -> int:
        """Count one request from ip. Returns 0 if allowed, else seconds until a slot frees up."""
        now = self._clock()
        with self._lock:
            hits = self._hits.pop(ip, None) or deque()
            while hits and now - hits[0] >= WINDOW_S:
                hits.popleft()
            if len(hits) >= self.per_minute:
                self._hits[ip] = hits
                return max(1, math.ceil(WINDOW_S - (now - hits[0])))
            hits.append(now)
            self._hits[ip] = hits  # most recently used last
            while len(self._hits) > MAX_TRACKED_IPS:
                self._hits.popitem(last=False)
            return 0

    def take_daily(self) -> bool:
        """Reserve one Claude call from today's (UTC) budget."""
        with self._lock:
            today = self._today()
            if today != self._day:
                self._day, self._used_today = today, 0
            if self._used_today >= self.daily_limit:
                return False
            self._used_today += 1
            return True

    def seconds_to_utc_midnight(self) -> int:
        now = dt.datetime.now(dt.UTC)
        tomorrow = dt.datetime.combine(now.date() + dt.timedelta(days=1), dt.time(), tzinfo=dt.UTC)
        return max(1, int((tomorrow - now).total_seconds()))

    def enter(self) -> bool:
        with self._lock:
            if self._in_flight >= self.max_concurrent:
                return False
            self._in_flight += 1
            return True

    def leave(self) -> None:
        with self._lock:
            self._in_flight = max(0, self._in_flight - 1)

    def enter_upload(self) -> bool:
        """Take one of the upload slots (False -> 429 busy). Release with leave_upload() in a finally."""
        with self._lock:
            if self._uploads >= self.max_uploads:
                return False
            self._uploads += 1
            return True

    def leave_upload(self) -> None:
        with self._lock:
            self._uploads = max(0, self._uploads - 1)

"""In-memory limits for /analyze-photo: per-IP rate, daily budgets of Claude calls (whole server and per
IP), concurrent uploads and concurrent analyses.

"Per IP" means per client_key(): an IPv4 address, or the /64 network of an IPv6 address (one subscriber
usually gets a whole /64, so per-address limits would be trivial to dodge).

State lives in this process only: it resets on restart and is not shared between workers (run one
uvicorn worker, or move this to Redis before scaling out).
"""

from __future__ import annotations

import datetime as dt
import ipaddress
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
DEFAULT_DAILY_PER_IP = 25
MAX_CONCURRENT = 4
# Bodies being read at once (SEC-02): each may hold up to 8 MiB in memory, and a slow client must not be
# able to open unlimited reads. Checked before the form is read; the analysis slots above come later.
MAX_UPLOADS = 8


def _count_from_env(name: str, value: str | None, default: int) -> int:
    """unset/empty -> default; otherwise an integer >= 0, anything else fails the start."""
    if value is None or not value.strip():
        return default
    try:
        limit = int(value.strip())
    except ValueError:
        raise ValueError(f"{name} must be an integer >= 0, got {value!r}") from None
    if limit < 0:
        raise ValueError(f"{name} must be an integer >= 0, got {value!r}")
    return limit


def daily_limit_from_env(value: str | None) -> int:
    """ARYKNET_PHOTO_DAILY_LIMIT: unset/empty -> 200; an integer >= 0 (0 disables the endpoint)."""
    return _count_from_env("ARYKNET_PHOTO_DAILY_LIMIT", value, DEFAULT_DAILY_LIMIT)


def daily_per_ip_from_env(value: str | None) -> int:
    """ARYKNET_PHOTO_DAILY_PER_IP: unset/empty -> 25; an integer >= 0 (0: no Claude calls for anyone)."""
    return _count_from_env("ARYKNET_PHOTO_DAILY_PER_IP", value, DEFAULT_DAILY_PER_IP)


def client_key(ip: str) -> str:
    """The unit every per-IP limit counts: IPv4 as is, IPv4-mapped IPv6 as IPv4, other IPv6 as its /64.

    Anything that is not an IP address (a test client name) is used as is.
    """
    try:
        addr = ipaddress.ip_address(ip.strip())
    except ValueError:
        return ip
    if isinstance(addr, ipaddress.IPv6Address):
        if addr.ipv4_mapped is not None:
            return str(addr.ipv4_mapped)
        return str(ipaddress.IPv6Network((addr, 64), strict=False))
    return str(addr)


class PhotoLimiter:
    def __init__(
        self,
        per_minute: int = PER_IP_PER_MINUTE,
        daily_limit: int | None = None,
        daily_per_ip: int | None = None,
        max_concurrent: int = MAX_CONCURRENT,
        max_uploads: int = MAX_UPLOADS,
        clock: Callable[[], float] = time.monotonic,
        today: Callable[[], dt.date] = lambda: dt.datetime.now(dt.UTC).date(),
    ) -> None:
        self.per_minute = per_minute
        self.daily_limit = (daily_limit if daily_limit is not None
                            else daily_limit_from_env(os.environ.get("ARYKNET_PHOTO_DAILY_LIMIT")))
        self.daily_per_ip = (daily_per_ip if daily_per_ip is not None
                             else daily_per_ip_from_env(os.environ.get("ARYKNET_PHOTO_DAILY_PER_IP")))
        self.max_concurrent = max_concurrent
        self.max_uploads = max_uploads
        self._clock = clock
        self._today = today
        self._lock = threading.Lock()
        self._hits: OrderedDict[str, deque[float]] = OrderedDict()
        self._day = today()
        self._used_today = 0
        self._used_by_ip: OrderedDict[str, int] = OrderedDict()
        self._in_flight = 0
        self._uploads = 0

    def reset(self) -> None:
        with self._lock:
            self._hits.clear()
            self._day = self._today()
            self._used_today = 0
            self._used_by_ip.clear()
            self._in_flight = 0
            self._uploads = 0

    def hit_ip(self, ip: str) -> int:
        """Count one request from ip. Returns 0 if allowed, else seconds until a slot frees up."""
        ip = client_key(ip)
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

    def take_daily(self, ip: str) -> bool:
        """Reserve one Claude call from today's (UTC) budgets: the server's and ip's. Both or neither."""
        key = client_key(ip)
        with self._lock:
            today = self._today()
            if today != self._day:
                self._day, self._used_today = today, 0
                self._used_by_ip.clear()
            used_by_ip = self._used_by_ip.pop(key, 0)
            self._used_by_ip[key] = used_by_ip  # most recently used last
            if self._used_today >= self.daily_limit or used_by_ip >= self.daily_per_ip:
                return False
            self._used_today += 1
            self._used_by_ip[key] = used_by_ip + 1
            while len(self._used_by_ip) > MAX_TRACKED_IPS:
                self._used_by_ip.popitem(last=False)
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

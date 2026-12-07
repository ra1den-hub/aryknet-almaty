# /// script
# requires-python = ">=3.12"
# dependencies = ["httpx>=0.27"]
# ///
"""Build the ArykNet graph of one area: OSM (Overpass) + SRTM elevations -> data/areas/<id>/aryk_graph.geojson,
data/areas/<id>/streets.geojson and, where the area wants them, building footprints for the offline basemap
-> data/areas/<id>/buildings.geojson.

Usage:
    uv run scripts/build_graph.py --area pilot            # network, raw answers cached in scripts/.cache/
    uv run scripts/build_graph.py --area pilot --offline  # rebuild from the cache only

Deterministic: no randomness, no build timestamps. A rebuild from the same cache is byte-identical.
Algorithm and file format: docs/architecture.md §5.2-5.4. Every rule here is a documented assumption.
"""

from __future__ import annotations

import argparse
import hashlib
import heapq
import json
import math
import sys
import time
from collections import defaultdict
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / "data"
CACHE = Path(__file__).resolve().parent / ".cache"
USER_AGENT = "ArykNet-build/0.1"

OVERPASS_MIRRORS = [
    "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
    "https://overpass.private.coffee/api/interpreter",
]
OPENTOPODATA_URL = "https://api.opentopodata.org/v1/srtm30m"
ELEV_BATCH = 100  # OpenTopoData public API: max 100 locations per request
ELEV_PAUSE_S = 1.1  # ... and max 1 call per second

GRAPH_HIGHWAYS = ("primary", "secondary", "tertiary", "residential", "unclassified", "pedestrian")
CLASS_RANK = {"primary": 0, "secondary": 1, "tertiary": 2, "unclassified": 3, "residential": 4, "pedestrian": 5}
DISPLAY_HIGHWAYS = {
    "motorway", "trunk", "primary", "secondary", "tertiary", "unclassified", "residential", "living_street",
    "service", "pedestrian", "road", "motorway_link", "trunk_link", "primary_link", "secondary_link",
    "tertiary_link",
}
AQUEDUCT_WATERWAYS = ("ditch", "drain", "canal")
RIVER_WATERWAYS = ("river", "stream")
RU_PREFIXES = ("улица ", "проспект ", "переулок ", "бульвар ", "площадь ")
KK_SUFFIXES = (" көшесі", " даңғылы", " тұйық көшесі", " бульвары", " алаңы")

EARTH_R = 6371008.8


def log(msg: str) -> None:
    print(msg, file=sys.stderr)


# ---------------------------------------------------------------- local metric projection


@dataclass(frozen=True)
class Proj:
    lat0: float
    lon0: float

    def xy(self, lon: float, lat: float) -> tuple[float, float]:
        k = math.cos(math.radians(self.lat0))
        return (math.radians(lon - self.lon0) * EARTH_R * k, math.radians(lat - self.lat0) * EARTH_R)

    def lonlat(self, x: float, y: float) -> tuple[float, float]:
        k = math.cos(math.radians(self.lat0))
        return (self.lon0 + math.degrees(x / (EARTH_R * k)), self.lat0 + math.degrees(y / EARTH_R))


def dist(a: tuple[float, float], b: tuple[float, float]) -> float:
    return math.hypot(a[0] - b[0], a[1] - b[1])


def point_polyline_dist(p: tuple[float, float], pts: list[tuple[float, float]]) -> float:
    best = math.inf
    for a, b in zip(pts, pts[1:]):
        dx, dy = b[0] - a[0], b[1] - a[1]
        ln2 = dx * dx + dy * dy
        t = 0.0 if ln2 == 0 else max(0.0, min(1.0, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / ln2))
        best = min(best, dist(p, (a[0] + t * dx, a[1] + t * dy)))
    return best


def polyline_position(p: tuple[float, float], pts: list[tuple[float, float]]) -> float:
    """Distance along the polyline to the projection of p."""
    best, best_t, acc = math.inf, 0.0, 0.0
    for a, b in zip(pts, pts[1:]):
        dx, dy = b[0] - a[0], b[1] - a[1]
        ln = math.hypot(dx, dy)
        t = 0.0 if ln == 0 else max(0.0, min(1.0, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (ln * ln)))
        d = dist(p, (a[0] + t * dx, a[1] + t * dy))
        if d < best:
            best, best_t = d, acc + t * ln
        acc += ln
    return best_t


def sub_polyline_interior(pts: list[tuple[float, float]], t0: float, t1: float) -> list[tuple[float, float]]:
    """Vertices of the polyline strictly between positions t0 and t1."""
    out, acc = [], 0.0
    for a, b in zip(pts, pts[1:]):
        acc += dist(a, b)
        if t0 < acc < t1 and b != pts[-1]:
            out.append(b)
    return out


def polyline_len(pts: list[tuple[float, float]]) -> float:
    return sum(dist(pts[i], pts[i + 1]) for i in range(len(pts) - 1))


def seg_intersection(p1, p2, p3, p4) -> tuple[float, float] | None:
    d = (p2[0] - p1[0]) * (p4[1] - p3[1]) - (p2[1] - p1[1]) * (p4[0] - p3[0])
    if abs(d) < 1e-12:
        return None
    t = ((p3[0] - p1[0]) * (p4[1] - p3[1]) - (p3[1] - p1[1]) * (p4[0] - p3[0])) / d
    u = ((p3[0] - p1[0]) * (p2[1] - p1[1]) - (p3[1] - p1[1]) * (p2[0] - p1[0])) / d
    if 0 <= t <= 1 and 0 <= u <= 1:
        return (p1[0] + t * (p2[0] - p1[0]), p1[1] + t * (p2[1] - p1[1]))
    return None


def line_intersection(p1, d1, p2, d2) -> tuple[float, float]:
    den = d1[0] * d2[1] - d1[1] * d2[0]
    t = ((p2[0] - p1[0]) * d2[1] - (p2[1] - p1[1]) * d2[0]) / den
    return (p1[0] + t * d1[0], p1[1] + t * d1[1])


def polygon_area(poly: list[tuple[float, float]]) -> float:
    s = 0.0
    for i in range(len(poly)):
        x1, y1 = poly[i]
        x2, y2 = poly[(i + 1) % len(poly)]
        s += x1 * y2 - x2 * y1
    return abs(s) / 2


def point_in_polygon(p: tuple[float, float], poly: list[tuple[float, float]]) -> bool:
    inside = False
    n = len(poly)
    for i in range(n):
        x1, y1 = poly[i]
        x2, y2 = poly[(i + 1) % n]
        if (y1 > p[1]) != (y2 > p[1]):
            x = x1 + (p[1] - y1) * (x2 - x1) / (y2 - y1)
            if x > p[0]:
                inside = not inside
    return inside


def expand_convex(poly: list[tuple[float, float]], margin: float) -> list[tuple[float, float]]:
    """Offset a convex counter-clockwise polygon outward by `margin` metres."""
    n = len(poly)
    lines = []
    for i in range(n):
        a, b = poly[i], poly[(i + 1) % n]
        dx, dy = b[0] - a[0], b[1] - a[1]
        ln = math.hypot(dx, dy)
        nx, ny = dy / ln, -dx / ln  # outward normal for a CCW polygon
        lines.append(((a[0] + nx * margin, a[1] + ny * margin), (dx, dy)))
    return [line_intersection(*lines[i - 1], *lines[i]) for i in range(n)]


def offset_polyline(pts: list[tuple[float, float]], off: float) -> list[tuple[float, float]]:
    """Shift a polyline sideways; positive = left of the direction of travel."""
    out = []
    n = len(pts)
    for i in range(n):
        normals = []
        for j in (i - 1, i):
            if 0 <= j < n - 1:
                dx, dy = pts[j + 1][0] - pts[j][0], pts[j + 1][1] - pts[j][1]
                ln = math.hypot(dx, dy) or 1.0
                normals.append((-dy / ln, dx / ln))
        nx = sum(v[0] for v in normals) / len(normals)
        ny = sum(v[1] for v in normals) / len(normals)
        ln = math.hypot(nx, ny) or 1.0
        out.append((pts[i][0] + nx / ln * off, pts[i][1] + ny / ln * off))
    return out


def sample_polyline(pts: list[tuple[float, float]], step: float) -> list[tuple[tuple[float, float], tuple[float, float]]]:
    """Points every `step` metres with the unit direction at each point."""
    out = []
    for i in range(len(pts) - 1):
        a, b = pts[i], pts[i + 1]
        ln = dist(a, b)
        if ln == 0:
            continue
        d = ((b[0] - a[0]) / ln, (b[1] - a[1]) / ln)
        k = max(1, int(ln // step))
        for j in range(k):
            t = (j + 0.5) / k
            out.append(((a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])), d))
    return out


# ---------------------------------------------------------------- names


def short_ru(name: str) -> str:
    low = name.lower()
    for p in RU_PREFIXES:
        if low.startswith(p):
            return name[len(p):]
    return name


def short_kk(name: str) -> str:
    for s in KK_SUFFIXES:
        if name.endswith(s):
            return name[: -len(s)]
    return name


def name_key(name: str) -> str:
    return short_ru(name).lower().replace("ё", "е").strip()


# ---------------------------------------------------------------- network with cache


def _cache_path(prefix: str, payload: str) -> Path:
    return CACHE / f"{prefix}_{hashlib.sha1(payload.encode('utf-8')).hexdigest()[:16]}.json"


def fetch_overpass(query: str, offline: bool) -> dict[str, Any]:
    path = _cache_path("overpass", query)
    if path.exists():
        log(f"overpass: cache {path.name}")
        return json.loads(path.read_text(encoding="utf-8"))
    if offline:
        raise SystemExit(f"--offline: no cached Overpass answer {path.name}; run once with network")
    import httpx

    last_err = "no mirrors"
    for url in OVERPASS_MIRRORS:
        for attempt in range(3):
            try:
                log(f"overpass: {url} (attempt {attempt + 1})")
                r = httpx.post(url, data={"data": query}, headers={"User-Agent": USER_AGENT}, timeout=180)
                if r.status_code == 200:
                    data = r.json()
                    if "elements" in data and not data.get("remark", "").startswith("runtime error"):
                        CACHE.mkdir(parents=True, exist_ok=True)
                        path.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
                        return data
                    last_err = f"{url}: {data.get('remark', 'no elements')}"
                else:
                    last_err = f"{url}: HTTP {r.status_code}"
            except (httpx.HTTPError, ValueError) as exc:
                last_err = f"{url}: {exc.__class__.__name__}"
            log(f"  failed: {last_err}")
            time.sleep(5 * 2**attempt)
    raise SystemExit(f"Overpass unavailable on all mirrors ({last_err})")


def fetch_elevations(points: list[tuple[float, float]], offline: bool) -> list[float] | None:
    """SRTM 30 m heights for (lon, lat) points, or None when the service and cache are unavailable."""
    out: list[float] = []
    called = False
    for i in range(0, len(points), ELEV_BATCH):
        chunk = points[i : i + ELEV_BATCH]
        locs = "|".join(f"{lat:.6f},{lon:.6f}" for lon, lat in chunk)
        path = _cache_path("srtm30m", locs)
        data = None
        if path.exists():
            data = json.loads(path.read_text(encoding="utf-8"))
        elif not offline:
            try:
                import httpx

                if called:
                    time.sleep(ELEV_PAUSE_S)
                called = True
                log(f"opentopodata: {len(chunk)} points")
                r = httpx.get(OPENTOPODATA_URL, params={"locations": locs},
                              headers={"User-Agent": USER_AGENT}, timeout=60)
                if r.status_code == 200 and r.json().get("status") == "OK":
                    data = r.json()
                    CACHE.mkdir(parents=True, exist_ok=True)
                    path.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
                else:
                    log(f"  opentopodata failed: HTTP {r.status_code}")
            except Exception as exc:  # network errors -> synthetic fallback
                log(f"  opentopodata failed: {exc.__class__.__name__}")
        if data is None:
            return None
        vals = [res.get("elevation") for res in data["results"]]
        if any(v is None for v in vals):
            return None
        out.extend(float(v) for v in vals)
    return out


# ---------------------------------------------------------------- graph building


@dataclass
class Way:
    id: int
    tags: dict[str, str]
    nodes: list[int]
    coords: list[tuple[float, float]]  # lon, lat


@dataclass
class Cluster:
    osm_nodes: list[int]
    x: float
    y: float
    keys: set[str] = field(default_factory=set)
    inside: bool = False
    id: str = ""


def parse_ways(data: dict[str, Any]) -> list[Way]:
    ways = []
    for el in data["elements"]:
        if el.get("type") != "way" or "geometry" not in el:
            continue
        coords = [(p["lon"], p["lat"]) for p in el["geometry"]]
        ways.append(Way(el["id"], el.get("tags", {}), el.get("nodes", []), coords))
    ways.sort(key=lambda w: w.id)
    return ways


def canonical(names: list[str]) -> str:
    counts: dict[str, int] = defaultdict(int)
    for n in names:
        counts[n] += 1
    return sorted(counts, key=lambda n: (-counts[n], n))[0]


class Builder:
    def __init__(self, area_id: str, areas: dict[str, Any], params: dict[str, Any], offline: bool):
        self.area_id = area_id
        self.area = areas["areas"][area_id]
        self.params = params
        self.build = params["build"]
        self.offline = offline
        self.outlet_streets: dict[str, list[str]] = {}
        w, s, e, n = self.area["bbox"]
        self.proj = Proj((s + n) / 2, (w + e) / 2)

    # -- step 1: OSM
    def query(self) -> str:
        w, s, e, n = self.area["bbox"]
        pad = 0.004  # ~350 m: continuing streets and waterways around the frame
        bb = f"{s - pad:.4f},{w - pad:.4f},{n + pad:.4f},{e + pad:.4f}"
        return (f'[out:json][timeout:120];(way["highway"]({bb});'
                f'way["waterway"~"^(ditch|drain|canal|river|stream)$"]({bb}););out body geom;')

    def buildings_query(self) -> str:
        """Building footprints, a separate query: the graph query and its cache stay untouched."""
        w, s, e, n = self.area["bbox"]
        pad = 0.0025  # covers the display box (frame + margin + ~150 m) with room to spare
        bb = f"{s - pad:.4f},{w - pad:.4f},{n + pad:.4f},{e + pad:.4f}"
        return (f'[out:json][timeout:120];(way["building"]({bb});'
                f'relation["building"]["type"="multipolygon"]({bb}););out body geom;')

    def load_osm(self) -> None:
        data = fetch_overpass(self.query(), self.offline)
        self.osm_base = data.get("osm3s", {}).get("timestamp_osm_base", "")
        self.ways = parse_ways(data)
        self.xy: dict[int, tuple[float, float]] = {}
        for w in self.ways:
            for nid, (lon, lat) in zip(w.nodes, w.coords):
                self.xy[nid] = self.proj.xy(lon, lat)
        graph_ways = [w for w in self.ways if w.tags.get("highway") in GRAPH_HIGHWAYS and w.tags.get("name")]
        by_key: dict[str, list[Way]] = defaultdict(list)
        for w in graph_ways:
            by_key[name_key(w.tags.get("name:ru") or w.tags["name"])].append(w)
        self.street_ways = dict(sorted(by_key.items()))
        self.ru: dict[str, str] = {}
        self.kk: dict[str, str] = {}
        for key, ws in self.street_ways.items():
            self.ru[key] = short_ru(canonical([w.tags.get("name:ru") or w.tags["name"] for w in ws]))
            self.kk[key] = short_kk(canonical([w.tags["name"] for w in ws]))

    # -- frame polygon from the real geometry of the boundary streets
    def street_key(self, label: str) -> str:
        key = name_key(label)
        if key not in self.street_ways:
            raise SystemExit(f"boundary street '{label}' not found in OSM data")
        return key

    def corner(self, k1: str, k2: str) -> tuple[float, float] | None:
        pts = []
        for w1 in self.street_ways[k1]:
            a = [self.proj.xy(*c) for c in w1.coords]
            for w2 in self.street_ways[k2]:
                b = [self.proj.xy(*c) for c in w2.coords]
                for i in range(len(a) - 1):
                    for j in range(len(b) - 1):
                        p = seg_intersection(a[i], a[i + 1], b[j], b[j + 1])
                        if p is not None:
                            pts.append(p)
        if not pts:
            return None
        return (sum(p[0] for p in pts) / len(pts), sum(p[1] for p in pts) / len(pts))

    def make_frame(self) -> None:
        ks, kn = self.street_key(self.area["south_street"]), self.street_key(self.area["north_street"])
        kw, ke = self.street_key(self.area["west_street"]), self.street_key(self.area["east_street"])
        self.boundary = {"south": ks, "north": kn, "west": kw, "east": ke}
        corners = {"sw": self.corner(ks, kw), "se": self.corner(ks, ke),
                   "ne": self.corner(kn, ke), "nw": self.corner(kn, kw)}
        given = self.area.get("corners", {})
        for name, p in corners.items():
            if p is None:
                if name not in given:
                    raise SystemExit(f"cannot locate frame corner {name}")
                corners[name] = self.proj.xy(*given[name])
                log(f"frame: corner {name} from areas.json")
            elif name in given:
                log(f"frame: corner {name} OSM vs areas.json: {dist(p, self.proj.xy(*given[name])):.1f} m")
        self.frame = [corners["sw"], corners["se"], corners["ne"], corners["nw"]]  # CCW
        self.frame_area = polygon_area(self.frame)
        self.frame_ext = expand_convex(self.frame, float(self.area["margin_m"]))

    # -- step 2: nodes = merged intersections of named streets
    def make_nodes(self) -> None:
        keys_at: dict[int, set[str]] = defaultdict(set)
        for key, ws in self.street_ways.items():
            for w in ws:
                for nid in w.nodes:
                    keys_at[nid].add(key)
        cand = sorted(nid for nid, ks in keys_at.items() if len(ks) >= 2)
        parent = {nid: nid for nid in cand}

        def find(a: int) -> int:
            while parent[a] != a:
                parent[a] = parent[parent[a]]
                a = parent[a]
            return a

        merge = float(self.build["geometry"]["node_merge_m"])
        for i, a in enumerate(cand):
            for b in cand[i + 1:]:
                if dist(self.xy[a], self.xy[b]) < merge:
                    ra, rb = find(a), find(b)
                    if ra != rb:
                        parent[max(ra, rb)] = min(ra, rb)
        groups: dict[int, list[int]] = defaultdict(list)
        for nid in cand:
            groups[find(nid)].append(nid)
        self.clusters: list[Cluster] = []
        self.cluster_of: dict[int, int] = {}
        for _, members in sorted(groups.items()):
            x = sum(self.xy[m][0] for m in members) / len(members)
            y = sum(self.xy[m][1] for m in members) / len(members)
            c = Cluster(sorted(members), x, y)
            for m in members:
                c.keys |= keys_at[m]
            c.inside = point_in_polygon((x, y), self.frame_ext)
            idx = len(self.clusters)
            self.clusters.append(c)
            for m in members:
                self.cluster_of[m] = idx
        inside = [c for c in self.clusters if c.inside]
        inside.sort(key=lambda c: (self.proj.lonlat(c.x, c.y)[1], self.proj.lonlat(c.x, c.y)[0]))
        width = max(3, len(str(len(inside))))
        for i, c in enumerate(inside):
            c.id = f"n{i + 1:0{width}d}"
        self.nodes = {c.id: c for c in inside}

    # -- street segments between neighbouring nodes
    def make_segments(self) -> None:
        self.segments: list[dict[str, Any]] = []
        best: dict[tuple[str, str, str], tuple[float, list[int], list[str]]] = {}
        for key, ws in self.street_ways.items():
            adj: dict[int, list[tuple[int, float, str]]] = defaultdict(list)
            for w in ws:
                hw = w.tags["highway"]
                for a, b in zip(w.nodes, w.nodes[1:]):
                    d = dist(self.xy[a], self.xy[b])
                    adj[a].append((b, d, hw))
                    adj[b].append((a, d, hw))  # aryks follow elevation, not one-way traffic
            starts: dict[int, list[int]] = defaultdict(list)
            for nid in sorted(adj):
                ci = self.cluster_of.get(nid)
                if ci is not None and self.clusters[ci].inside and key in self.clusters[ci].keys:
                    starts[ci].append(nid)
            for ci, srcs in sorted(starts.items()):
                # Dijkstra from all OSM nodes of the cluster; stop at the first node of another cluster.
                dist_to: dict[int, float] = {}
                prev: dict[int, tuple[int, str] | None] = {}
                heap: list[tuple[float, int]] = []
                for s in srcs:
                    dist_to[s] = 0.0
                    prev[s] = None
                    heap.append((0.0, s))
                heapq.heapify(heap)
                done: set[int] = set()
                while heap:
                    d, u = heapq.heappop(heap)
                    if u in done:
                        continue
                    done.add(u)
                    cu = self.cluster_of.get(u)
                    if cu is not None and cu != ci:
                        other = self.clusters[cu]
                        if other.inside:
                            path, hws = [u], []
                            p = prev[u]
                            while p is not None:
                                path.append(p[0])
                                hws.append(p[1])
                                p = prev[p[0]]
                            path.reverse()
                            a_id, b_id = self.clusters[ci].id, other.id
                            pair = (min(a_id, b_id), max(a_id, b_id), key)
                            if a_id > b_id:
                                path.reverse()
                            cand = (d, path, hws)
                            if pair not in best or (cand[0], cand[1]) < (best[pair][0], best[pair][1]):
                                best[pair] = cand
                        continue  # never walk through another intersection
                    for v, w_len, hw in sorted(adj[u]):
                        if self.cluster_of.get(v) == ci and v not in dist_to:
                            dist_to[v] = d
                            prev[v] = None
                            heapq.heappush(heap, (d, v))
                            continue
                        nd = d + w_len
                        if nd < dist_to.get(v, math.inf) - 1e-9:
                            dist_to[v] = nd
                            prev[v] = (u, hw)
                            heapq.heappush(heap, (nd, v))
        merge = float(self.build["geometry"]["node_merge_m"])
        direct: dict[tuple[str, str, str], dict[str, Any]] = {}
        split: dict[tuple[str, str, str], dict[str, Any]] = {}
        for (a_id, b_id, key), (_, path, hws) in sorted(best.items()):
            a, b = self.nodes[a_id], self.nodes[b_id]
            interior = [self.xy[n] for n in path if self.cluster_of.get(n) is None]
            pts = [(a.x, a.y)] + interior + [(b.x, b.y)]
            edge_count: dict[str, int] = defaultdict(int)
            for hw in hws:
                edge_count[hw] += 1
            highway = sorted(edge_count, key=lambda h: (-edge_count[h], CLASS_RANK[h]))[0]
            # A carriageway of a dual street may bypass an intersection that only the other
            # carriageway shares: such a segment passes another node of the same street.
            # It is cut at the bypassed node(s) instead of creating a false long edge.
            bypass = sorted((polyline_position((c.x, c.y), pts), c.id) for c in self.nodes.values()
                            if c.id not in (a_id, b_id) and key in c.keys
                            and point_polyline_dist((c.x, c.y), pts) < merge)
            if not bypass:
                direct[(a_id, b_id, key)] = {"a": a_id, "b": b_id, "key": key, "pts": pts, "highway": highway}
                continue
            log(f"split bypass segment {a_id}-{b_id} ({self.ru[key]}) at {[c for _, c in bypass]}")
            stops = [(0.0, a_id)] + bypass + [(polyline_len(pts), b_id)]
            for (t0, u), (t1, v) in zip(stops, stops[1:]):
                cu, cv = self.nodes[u], self.nodes[v]
                piece = [(cu.x, cu.y)] + sub_polyline_interior(pts, t0, t1) + [(cv.x, cv.y)]
                lo, hi = (u, v) if u < v else (v, u)
                if u > v:
                    piece.reverse()
                k = (lo, hi, key)
                cand = {"a": lo, "b": hi, "key": key, "pts": piece, "highway": highway}
                if k not in split or polyline_len(piece) < polyline_len(split[k]["pts"]):
                    split[k] = cand
        merged = dict(split)
        merged.update(direct)  # a segment found directly wins over a piece of a split bypass
        for k in sorted(merged):
            seg = merged[k]
            seg["length"] = polyline_len(seg["pts"])
            self.segments.append(seg)
        self.neigh: dict[str, list[tuple[str, int]]] = defaultdict(list)
        for i, s in enumerate(self.segments):
            self.neigh[s["a"]].append((s["b"], i))
            self.neigh[s["b"]].append((s["a"], i))
        # Intersections left without any segment (e.g. after dropping bypasses) are not graph nodes.
        for nid in list(self.nodes):
            if nid not in self.neigh:
                log(f"drop isolated node {nid}")
                del self.nodes[nid]

    # -- step 3: elevations
    def make_elevations(self) -> None:
        ids = sorted(self.nodes)
        lonlat = [self.proj.lonlat(self.nodes[i].x, self.nodes[i].y) for i in ids]
        el = self.build["elevation"]
        raw = fetch_elevations(lonlat, self.offline)
        ys = [self.nodes[i].y for i in ids]
        if raw is None:
            self.elev_source = "synthetic"
            slope = float(el["fallback_slope"])
            self.plane = [900.0, 0.0, -slope]
            y0 = min(ys)
            self.raw = dict(zip(ids, [900.0 - slope * (y - y0) for y in ys]))
            self.elev = dict(self.raw)
            log("elevation: SYNTHETIC plane (OpenTopoData unavailable)")
            return
        self.elev_source = "srtm30m"
        self.raw = dict(zip(ids, raw))
        # Least-squares plane z = c0 + c1*x + c2*y
        xs = [self.nodes[i].x for i in ids]
        n = len(ids)
        sx, sy, sz = sum(xs), sum(ys), sum(raw)
        sxx = sum(x * x for x in xs)
        syy = sum(y * y for y in ys)
        sxy = sum(x * y for x, y in zip(xs, ys))
        sxz = sum(x * z for x, z in zip(xs, raw))
        syz = sum(y * z for y, z in zip(ys, raw))
        coef = solve3([[n, sx, sy], [sx, sxx, sxy], [sy, sxy, syy]], [sz, sxz, syz])
        self.plane = coef
        w = float(el["residual_weight"])
        blended = {}
        for i, x, y, z in zip(ids, xs, ys, raw):
            p = coef[0] + coef[1] * x + coef[2] * y
            blended[i] = p + w * (z - p)
        self.elev = self.fill_pits(blended)

    def fill_pits(self, z: dict[str, float]) -> dict[str, float]:
        """Priority-flood from outlets; pits shallower than pit_min_depth_m are filled (+1 cm per step)."""
        outlets = self.outlet_ids()
        filled = dict(z)
        seen = set(outlets)
        heap = [(z[o], o) for o in sorted(outlets)]
        heapq.heapify(heap)
        while heap:
            h, u = heapq.heappop(heap)
            for v, _ in sorted(self.neigh[u]):
                if v in seen:
                    continue
                seen.add(v)
                filled[v] = max(z[v], h + 0.01)
                heapq.heappush(heap, (filled[v], v))
        raised = {i for i in z if filled[i] > z[i] + 1e-9}
        min_depth = float(self.build["elevation"]["pit_min_depth_m"])
        out = dict(z)
        self.lowlands: list[str] = []
        done: set[str] = set()
        for start in sorted(raised):
            if start in done:
                continue
            comp, stack = [], [start]
            done.add(start)
            while stack:
                u = stack.pop()
                comp.append(u)
                for v, _ in self.neigh[u]:
                    if v in raised and v not in done:
                        done.add(v)
                        stack.append(v)
            depth = max(filled[i] - z[i] for i in comp)
            if depth < min_depth:
                for i in comp:
                    out[i] = filled[i]
            else:
                self.lowlands.extend(sorted(comp))
                log(f"elevation: lowland kept ({len(comp)} nodes, depth {depth:.2f} m): {sorted(comp)}")
        return out

    def outlet_capacity(self, nid: str) -> float:
        """Capacity of the collector at an outlet node.

        The aryk network does not end at the frame: streets continue beyond the north street.
        The outlet takes what the aryks of the continuing streets can carry downhill
        (Manning, same lining rules, slope of the fitted elevation plane along the street),
        and never less than build.outlet.min_lps.
        """
        cfg = self.build["outlet"]
        node = self.nodes[nid]
        total = 0.0
        reach = float(cfg["continuation_search_m"])
        self.outlet_streets.setdefault(nid, [])
        for key in sorted(node.keys & set(self.street_ways)):
            far = None
            for w in self.street_ways[key]:
                for c in w.coords:
                    p = self.proj.xy(*c)
                    d = dist(p, (node.x, node.y))
                    if d <= reach and not point_in_polygon(p, self.frame_ext):
                        nearest = min(self.nodes.values(), key=lambda c: (dist(p, (c.x, c.y)), c.id))
                        if nearest.id != nid:
                            continue  # this continuation leaves the frame through another node
                        if far is None or d > far[0]:
                            far = (d, p)
            if far is None:
                continue
            dx, dy = far[1][0] - node.x, far[1][1] - node.y
            ln = math.hypot(dx, dy)
            downhill = -(self.plane[1] * dx + self.plane[2] * dy) / ln
            if downhill <= 0:
                continue  # the street leaves the frame uphill: no water exits that way
            hw = min((w.tags["highway"] for w in self.street_ways[key]), key=lambda h: CLASS_RANK[h])
            sides = {"primary": 2, "secondary": 2, "tertiary": 2, "residential": 1, "unclassified": 1}.get(hw, 0)
            wc = {"primary": "wide", "secondary": "wide", "tertiary": "medium"}.get(hw, "narrow")
            typ = "concreted" if hw == "primary" else "open"
            q = sides * manning(self.build["manning"], wc, typ, downhill)
            if q > 0:
                total += q
                self.outlet_streets[nid].append(self.ru[key])
        return max(total, float(cfg["min_lps"]))

    def outlet_ids(self) -> list[str]:
        north = self.boundary["north"]
        return sorted(i for i, c in self.nodes.items() if north in c.keys)

    # -- steps 4-8 and output
    def assemble(self) -> tuple[dict[str, Any], dict[str, Any]]:
        b = self.build
        ids = sorted(self.nodes)
        elev = {i: round(self.elev[i], 3) for i in ids}
        lonlat = {i: self.proj.lonlat(self.nodes[i].x, self.nodes[i].y) for i in ids}
        order_ids = sorted(ids, key=lambda i: (-elev[i], round(lonlat[i][1], 7), round(lonlat[i][0], 7), i))
        order = {nid: k for k, nid in enumerate(order_ids)}
        outlets = set(self.outlet_ids())
        if not outlets:
            raise SystemExit("self-check: no outlet nodes on the north street")

        # surface receiver: steepest strictly lower street neighbour
        surface_to: dict[str, str | None] = {}
        for i in ids:
            if i in outlets:
                surface_to[i] = None
                continue
            best = None
            for j, si in sorted(self.neigh[i]):
                if elev[j] < elev[i]:
                    s = (elev[i] - elev[j]) / max(self.segments[si]["length"], 1.0)
                    cand = (-s, order[j], j)
                    if best is None or cand < best:
                        best = cand
            surface_to[i] = best[2] if best else None

        # catchment: frame area × share, proportional to half the incident street length, clamped
        cat_p = b["catchment"]
        total = self.frame_area * float(cat_p["share"])
        weight = {i: 0.5 * sum(self.segments[si]["length"] for _, si in self.neigh[i]) for i in ids}
        catchment = distribute(total, weight, float(cat_p["min_m2"]), float(cat_p["max_m2"]),
                               float(cat_p["default_m2"]))

        node_streets = {i: sorted(self.nodes[i].keys & set(self.street_ways),
                                  key=lambda k: (self.best_rank(k), self.ru[k])) for i in ids}
        features: list[dict[str, Any]] = []
        for i in order_ids:
            ks = node_streets[i]
            features.append(feature_point(lonlat[i], {
                "kind": "node", "id": i, "elev_m": elev[i], "order": order[i],
                "label": " × ".join(self.ru[k] for k in ks),
                "label_kk": " × ".join(self.kk[k] for k in ks),
                "streets": [self.ru[k] for k in ks],
                "catchment_m2": round(catchment[i], 1),
                "is_outlet": i in outlets,
                "outlet_capacity_lps": round(self.outlet_capacity(i), 3) if i in outlets else 0,
                "is_sink": surface_to[i] is None and i not in outlets,
                "surface_to": surface_to[i],
            }))

        aryks, streets = self.make_aryks(order, elev, node_streets)
        features.extend(sorted(aryks, key=lambda f: f["properties"]["id"]))
        features.extend(sorted(streets, key=lambda f: f["properties"]["id"]))
        ext_ll = [self.proj.lonlat(*p) for p in self.frame_ext]
        meta = {
            "area": self.area_id,
            "bbox": [round(min(p[0] for p in ext_ll), 6), round(min(p[1] for p in ext_ll), 6),
                     round(max(p[0] for p in ext_ll), 6), round(max(p[1] for p in ext_ll), 6)],
            "frame": [[round(c, 6) for c in self.proj.lonlat(*p)] for p in self.frame],
            "area_m2": round(self.frame_area, 1),
            "osm_base": self.osm_base,
            "elevation_source": self.elev_source,
            "params_version": self.params["version"],
            "attribution": "© OpenStreetMap contributors (ODbL); SRTM 30 m via OpenTopoData",
        }
        graph = {"type": "FeatureCollection", "meta": meta, "features": features}
        return graph, self.make_display(ext_ll)

    def best_rank(self, key: str) -> int:
        return min(CLASS_RANK[w.tags["highway"]] for w in self.street_ways[key])

    def make_aryks(self, order, elev, node_streets):
        b = self.build
        g = b["geometry"]
        man = b["manning"]
        osm_lines = self.waterway_segments()
        aryks: list[dict[str, Any]] = []
        streets: list[dict[str, Any]] = []
        used_ids: set[str] = set()
        for seg in self.segments:
            a, bb = seg["a"], seg["b"]
            sid = unique_id(f"s_{a}_{bb}", used_ids)
            streets.append(feature_line([self.proj.lonlat(*p) for p in seg["pts"]], {
                "kind": "street", "id": sid, "a": a, "b": bb, "name": self.ru[seg["key"]],
                "name_kk": self.kk[seg["key"]], "highway": seg["highway"], "length_m": round(seg["length"], 2)}))
            frm, to = (a, bb) if order[a] < order[bb] else (bb, a)
            pts = seg["pts"] if frm == a else list(reversed(seg["pts"]))
            hw = seg["highway"]
            sides = {"primary": ["L", "R"], "secondary": ["L", "R"], "tertiary": ["L", "R"],
                     "residential": ["R"], "unclassified": ["R"], "pedestrian": []}[hw]
            matches = {s: self.match_osm(pts, s, osm_lines, float(g["osm_snap_m"])) for s in ("L", "R")}
            length = seg["length"]
            slope = max(0.0, (elev[frm] - elev[to]) / max(length, 1.0))
            to_major = any(self.best_rank(k) <= CLASS_RANK["secondary"] for k in node_streets[to] if k != seg["key"])
            for side in ("L", "R"):
                m = matches[side]
                if side not in sides and m is None:
                    continue
                wc = {"primary": "wide", "secondary": "wide", "tertiary": "medium"}.get(hw, "narrow")
                typ = "pipe" if to_major else ("concreted" if hw == "primary" else "open")
                off = float(g["side_offset_m"])
                source = "generated"
                if m is not None:
                    source = "osm"
                    off = m["offset"]
                    if m["width"] is not None:
                        wc = "narrow" if m["width"] <= 0.35 else ("medium" if m["width"] <= 0.5 else "wide")
                    if m["tunnel"]:
                        typ = "pipe"
                q = manning(man, wc, typ, slope)
                if typ == "pipe":
                    q = min(q, float(b["pipe_capacity_lps"][wc]))
                geom = offset_polyline(pts, off if side == "L" else -off)
                aid = unique_id(f"a_{frm}_{to}_{side}", used_ids)
                aryks.append(feature_line([self.proj.lonlat(*p) for p in geom], {
                    "kind": "aryk", "id": aid, "from": frm, "to": to, "street": self.ru[seg["key"]],
                    "street_kk": self.kk[seg["key"]], "side": "left" if side == "L" else "right",
                    "width_class": wc, "type": typ, "base_capacity_lps": round(q, 3), "k_clog": 0,
                    "source": source, "length_m": round(length, 2), "slope": round(slope, 5)}))
        return aryks, streets

    def waterway_segments(self):
        segs = []
        for w in self.ways:
            if w.tags.get("waterway") not in AQUEDUCT_WATERWAYS:
                continue
            width = None
            try:
                width = float(w.tags["width"].replace(",", ".").split()[0]) if "width" in w.tags else None
            except ValueError:
                width = None
            tunnel = "tunnel" in w.tags and w.tags["tunnel"] != "no"
            pts = [self.proj.xy(*c) for c in w.coords]
            for p, q in zip(pts, pts[1:]):
                if dist(p, q) > 0:
                    segs.append((p, q, width, tunnel))
        return segs

    @staticmethod
    def match_osm(pts, side, osm_lines, snap):
        """OSM waterway along this side: within `snap` m, angle < 30°, covering ≥ 50 % of the length."""
        samples = sample_polyline(pts, 5.0)
        if not samples:
            return None
        hits = []
        cos30 = math.cos(math.radians(30))
        for p, d in samples:
            best = None
            for a, b, width, tunnel in osm_lines:
                dx, dy = b[0] - a[0], b[1] - a[1]
                ln = math.hypot(dx, dy)
                if abs((dx * d[0] + dy * d[1]) / ln) < cos30:
                    continue
                t = max(0.0, min(1.0, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (ln * ln)))
                c = (a[0] + t * dx, a[1] + t * dy)
                dd = dist(p, c)
                if dd > snap:
                    continue
                lateral = d[0] * (c[1] - p[1]) - d[1] * (c[0] - p[0])  # > 0: left of travel direction
                if (lateral > 0) != (side == "L") or abs(lateral) < 1.0:
                    continue
                if best is None or dd < best[0]:
                    best = (dd, abs(lateral), width, tunnel)
            if best is not None:
                hits.append(best)
        if len(hits) < 0.5 * len(samples):
            return None
        offs = sorted(h[1] for h in hits)
        widths = [h[2] for h in hits if h[2] is not None]
        return {"offset": offs[len(offs) // 2],
                "width": sorted(widths)[len(widths) // 2] if widths else None,
                "tunnel": sum(1 for h in hits if h[3]) > len(hits) / 2}

    def make_display(self, ext_ll) -> dict[str, Any]:
        w, s, e, n = display_box(ext_ll)

        def inside(c):
            return w <= c[0] <= e and s <= c[1] <= n

        feats = []
        for way in self.ways:
            hw = way.tags.get("highway")
            ww = way.tags.get("waterway")
            if hw in DISPLAY_HIGHWAYS:
                props = {"kind": "street", "id": f"w{way.id}", "highway": hw,
                         "name": short_ru(way.tags.get("name:ru") or way.tags.get("name") or "") or None}
            elif ww in RIVER_WATERWAYS:
                props = {"kind": "river", "id": f"w{way.id}", "waterway": ww,
                         "name": way.tags.get("name:ru") or way.tags.get("name"),
                         "tunnel": "tunnel" in way.tags and way.tags["tunnel"] != "no"}
            else:
                continue
            # keep runs of the polyline that touch the display box
            run: list[tuple[float, float]] = []
            parts = []
            cs = way.coords
            for k in range(len(cs)):
                keep = inside(cs[k]) or (k > 0 and inside(cs[k - 1])) or (k + 1 < len(cs) and inside(cs[k + 1]))
                if keep:
                    run.append(cs[k])
                elif run:
                    parts.append(run)
                    run = []
            if run:
                parts.append(run)
            for pi, part in enumerate(p for p in parts if len(p) >= 2):
                pid = props["id"] if pi == 0 else f"{props['id']}_{pi}"
                feats.append(feature_line(part, {**props, "id": pid}))
        feats.sort(key=lambda f: (f["properties"]["kind"], f["properties"]["id"]))
        return {"type": "FeatureCollection",
                "meta": {"area": self.area_id, "osm_base": self.osm_base,
                         "attribution": "© OpenStreetMap contributors (ODbL)"},
                "features": feats}


def display_box(ext_ll) -> tuple[float, float, float, float]:
    """(w, s, e, n) of the basemap: extended frame + ~160 m around it."""
    return (min(p[0] for p in ext_ll) - 0.002, min(p[1] for p in ext_ll) - 0.0015,
            max(p[0] for p in ext_ll) + 0.002, max(p[1] for p in ext_ll) + 0.0015)


# ---------------------------------------------------------------- building footprints


Ring = list[tuple[float, float]]  # lon, lat; closed (first == last)


def signed_area_ll(ring: Ring) -> float:
    """Shoelace in degrees: > 0 for counter-clockwise. Sign is all we need."""
    return sum(ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1] for i in range(len(ring) - 1)) / 2


def clean_ring(coords: list[tuple[float, float]], ccw: bool) -> Ring | None:
    """Round to 6 decimals (~0.1 m), drop repeated vertices, close, orient (RFC 7946 §3.1.6)."""
    pts: Ring = []
    for lon, lat in coords:
        p = (round(lon, 6), round(lat, 6))
        if not pts or pts[-1] != p:
            pts.append(p)
    if len(pts) > 1 and pts[0] == pts[-1]:
        pts.pop()
    if len(pts) < 3:
        return None
    pts.append(pts[0])
    a = signed_area_ll(pts)
    if a == 0:
        return None
    if (a > 0) != ccw:
        pts.reverse()
    return pts


def join_rings(parts: list[list[tuple[float, float]]]) -> list[list[tuple[float, float]]] | None:
    """Join open member ways into closed rings by shared endpoints; None if some ring stays open."""
    todo = [list(p) for p in parts if len(p) >= 2]
    rings = []
    while todo:
        cur = todo.pop(0)
        while cur[0] != cur[-1]:
            for k, p in enumerate(todo):
                if p[0] == cur[-1]:
                    cur.extend(p[1:])
                elif p[-1] == cur[-1]:
                    cur.extend(reversed(p[:-1]))
                elif p[-1] == cur[0]:
                    cur[:0] = p[:-1]
                elif p[0] == cur[0]:
                    cur[:0] = list(reversed(p[1:]))
                else:
                    continue
                todo.pop(k)
                break
            else:
                return None
        rings.append(cur)
    return rings


def parse_levels(tags: dict[str, str]) -> int | float | None:
    raw = tags.get("building:levels", "").strip().replace(",", ".")
    try:
        v = float(raw)
    except ValueError:
        return None
    if not (0 < v <= 100):
        return None
    return int(v) if v.is_integer() else v


def make_buildings(data: dict[str, Any], box: tuple[float, float, float, float], area_id: str) -> dict[str, Any]:
    """Building footprints touching the display box: whole polygons, no clipping.

    Closed ways tagged building=* -> Polygon; multipolygon relations -> Polygon/MultiPolygon with holes.
    Properties: kind "building", levels from building:levels when it is a plain number.
    """
    w, s, e, n = box

    def touches(rings: list[Ring]) -> bool:
        return any(w <= lon <= e and s <= lat <= n for r in rings for lon, lat in r)

    items: list[tuple[tuple[int, int], dict[str, Any]]] = []
    for el in data.get("elements", []):
        tags = el.get("tags", {})
        if tags.get("building", "no") == "no":
            continue
        polys: list[list[Ring]] = []
        if el.get("type") == "way" and "geometry" in el:
            coords = [(p["lon"], p["lat"]) for p in el["geometry"]]
            if len(coords) < 4 or coords[0] != coords[-1]:
                continue  # not a closed outline
            outer = clean_ring(coords, ccw=True)
            if outer:
                polys.append([outer])
        elif el.get("type") == "relation":
            parts: dict[str, list[list[tuple[float, float]]]] = {"outer": [], "inner": []}
            for m in el.get("members", []):
                if m.get("type") == "way" and m.get("role") in parts and m.get("geometry"):
                    parts[m["role"]].append([(p["lon"], p["lat"]) for p in m["geometry"]])
            outers, inners = join_rings(parts["outer"]), join_rings(parts["inner"])
            if not outers or inners is None:
                log(f"buildings: relation {el['id']} skipped (open rings)")
                continue
            outer_rings = [r for r in (clean_ring(c, ccw=True) for c in outers) if r]
            polys = [[r] for r in outer_rings]
            for c in inners:
                hole = clean_ring(c, ccw=False)
                if hole is None:
                    continue
                for poly in polys:
                    if point_in_polygon(hole[0], poly[0]):
                        poly.append(hole)
                        break
        if not polys or not touches([p[0] for p in polys]):
            continue
        if len(polys) == 1:
            geom = {"type": "Polygon", "coordinates": [[list(c) for c in r] for r in polys[0]]}
        else:
            geom = {"type": "MultiPolygon", "coordinates": [[[list(c) for c in r] for r in p] for p in polys]}
        props: dict[str, Any] = {"kind": "building"}
        levels = parse_levels(tags)
        if levels is not None:
            props["levels"] = levels
        key = (0 if el["type"] == "way" else 1, el["id"])
        items.append((key, {"type": "Feature", "geometry": geom, "properties": props}))
    items.sort(key=lambda t: t[0])
    return {"type": "FeatureCollection",
            "meta": {"area": area_id, "osm_base": data.get("osm3s", {}).get("timestamp_osm_base", ""),
                     "attribution": "© OpenStreetMap contributors (ODbL)"},
            "features": [f for _, f in items]}


def unique_id(base: str, used: set[str]) -> str:
    cand, k = base, 2
    while cand in used:
        cand = f"{base}{k}"
        k += 1
    used.add(cand)
    return cand


def solve3(m: list[list[float]], v: list[float]) -> list[float]:
    a = [row[:] + [v[i]] for i, row in enumerate(m)]
    for c in range(3):
        piv = max(range(c, 3), key=lambda r: abs(a[r][c]))
        a[c], a[piv] = a[piv], a[c]
        for r in range(3):
            if r != c:
                f = a[r][c] / a[c][c]
                a[r] = [x - f * y for x, y in zip(a[r], a[c])]
    return [a[i][3] / a[i][i] for i in range(3)]


def distribute(total: float, weight: dict[str, float], lo: float, hi: float, default: float) -> dict[str, float]:
    """Split `total` proportionally to weights, clamped to [lo, hi], keeping the exact sum.

    Nodes without adjacent street length get `default`; the rest is shared by weight.
    """
    keys = sorted(weight)
    fixed: dict[str, float] = {k: min(max(default, lo), hi) for k in keys if weight[k] <= 0}
    out: dict[str, float] = {}
    for _ in range(100):
        free = [k for k in keys if k not in fixed]
        if not free:
            break
        rest = total - sum(fixed.values())
        wsum = sum(weight[k] for k in free)
        for k in free:
            out[k] = rest * weight[k] / wsum
        # One direction per step: capping the largest frees area that may lift the smallest.
        clamped = {k: hi for k in free if out[k] > hi} or {k: lo for k in free if out[k] < lo}
        if not clamped:
            break
        fixed.update(clamped)
    out.update(fixed)
    return out


def manning(man: dict[str, Any], wc: str, typ: str, slope: float) -> float:
    n = float(man["n"][typ])
    bw = float(man["width_m"][wc])
    h = float(man["depth_m"][wc])
    # Effective bed slope: at least min_slope (flat streets still drain), at most max_slope
    # (steep aryks are stepped with drops/weirs that dissipate energy).
    s = min(max(slope, float(man["min_slope"])), float(man.get("max_slope", 1.0)))
    r = bw * h / (bw + 2 * h)
    return (1.0 / n) * bw * h * r ** (2.0 / 3.0) * math.sqrt(s) * 1000.0


def feature_point(lonlat, props) -> dict[str, Any]:
    return {"type": "Feature", "geometry": {"type": "Point", "coordinates": [round(lonlat[0], 6), round(lonlat[1], 6)]},
            "properties": props}


def feature_line(coords, props) -> dict[str, Any]:
    return {"type": "Feature",
            "geometry": {"type": "LineString", "coordinates": [[round(c[0], 6), round(c[1], 6)] for c in coords]},
            "properties": props}


def dump_fc(fc: dict[str, Any]) -> str:
    """One feature per line: diff-friendly and byte-stable."""
    head = '{"type": "FeatureCollection",\n "meta": ' + json.dumps(fc["meta"], ensure_ascii=False) + ',\n "features": [\n'
    body = ",\n".join("  " + json.dumps(f, ensure_ascii=False) for f in fc["features"])
    return head + body + "\n ]}\n"


def self_check(graph: dict[str, Any]) -> dict[str, Any]:
    nodes = {f["properties"]["id"]: f["properties"] for f in graph["features"] if f["properties"]["kind"] == "node"}
    aryks = [f["properties"] for f in graph["features"] if f["properties"]["kind"] == "aryk"]
    errors = []
    for a in aryks:
        if nodes[a["from"]]["order"] >= nodes[a["to"]]["order"]:
            errors.append(f"aryk {a['id']} against order")
        if a["base_capacity_lps"] <= 0:
            errors.append(f"aryk {a['id']} without capacity")
    if not any(n["is_outlet"] for n in nodes.values()):
        errors.append("no outlet")
    for nid, n in nodes.items():
        if not (n["surface_to"] or n["is_sink"] or n["is_outlet"]):
            errors.append(f"node {nid}: no surface_to / sink / outlet")
        if n["surface_to"] and nodes[n["surface_to"]]["order"] <= n["order"]:
            errors.append(f"node {nid}: surface_to against order")
    if errors:
        raise SystemExit("self-check failed:\n  " + "\n  ".join(errors))
    elevs = [n["elev_m"] for n in nodes.values()]
    return {
        "nodes": len(nodes),
        "aryks": len(aryks),
        "aryks_osm": sum(1 for a in aryks if a["source"] == "osm"),
        "aryks_generated": sum(1 for a in aryks if a["source"] == "generated"),
        "aryks_pipe": sum(1 for a in aryks if a["type"] == "pipe"),
        "streets": sum(1 for f in graph["features"] if f["properties"]["kind"] == "street"),
        "outlets": {nid: n["outlet_capacity_lps"] for nid, n in sorted(nodes.items()) if n["is_outlet"]},
        "sinks": sorted(nid for nid, n in nodes.items() if n["is_sink"]),
        "gap_nodes": sorted(nid for nid in nodes if not any(a["from"] == nid for a in aryks)
                            and not nodes[nid]["is_outlet"]),
        "elev_range_m": [min(elevs), max(elevs)],
        "catchment_sum_m2": round(sum(n["catchment_m2"] for n in nodes.values()), 1),
        "area_m2": graph["meta"]["area_m2"],
        "elevation_source": graph["meta"]["elevation_source"],
    }


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    areas = json.loads((DATA / "areas.json").read_text(encoding="utf-8"))
    ap.add_argument("--area", default=areas["default"], choices=list(areas["areas"]))
    ap.add_argument("--offline", action="store_true", help="use only scripts/.cache, no network")
    ap.add_argument("--out", type=Path, default=None, help="output graph path (default data/areas/<area>/aryk_graph.geojson)")
    ap.add_argument("--params", type=Path, default=DATA / "model_params.json", help="model parameters (calibration runs)")
    ap.add_argument("--streets-out", type=Path, default=None, help="default data/areas/<area>/streets.geojson")
    ap.add_argument("--buildings-out", type=Path, default=None, help="default data/areas/<area>/buildings.geojson")
    args = ap.parse_args(argv)

    params = json.loads(args.params.read_text(encoding="utf-8"))
    b = Builder(args.area, areas, params, args.offline)
    b.load_osm()
    b.make_frame()
    b.make_nodes()
    b.make_segments()
    b.make_elevations()
    graph, display = b.assemble()
    summary = self_check(graph)
    ext_ll = [b.proj.lonlat(*p) for p in b.frame_ext]
    buildings = make_buildings(fetch_overpass(b.buildings_query(), b.offline), display_box(ext_ll), b.area_id)
    summary["buildings"] = len(buildings["features"])
    for nid, sts in sorted(b.outlet_streets.items()):
        log(f"outlet {nid}: continues along {sts or '-'}")

    area_dir = DATA / "areas" / b.area_id
    area_dir.mkdir(parents=True, exist_ok=True)
    out = args.out or area_dir / "aryk_graph.geojson"
    sout = args.streets_out or area_dir / "streets.geojson"
    bout = args.buildings_out or area_dir / "buildings.geojson"
    out.write_text(dump_fc(graph), encoding="utf-8")
    sout.write_text(dump_fc(display), encoding="utf-8")
    bout.write_text(dump_fc(buildings), encoding="utf-8")
    print(json.dumps(summary, ensure_ascii=False, indent=1))
    print(f"wrote {out}, {sout} and {bout}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

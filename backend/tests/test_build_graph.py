"""scripts/build_graph.py: helpers, committed graph/streets/buildings integrity, byte-identical rebuild."""

from __future__ import annotations

import importlib.util
import json
import math
import subprocess
import sys
from pathlib import Path

import pytest

from app.paths import DATA_DIR, GRAPH_FILE, PARAMS_FILE

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "scripts" / "build_graph.py"
CACHE = ROOT / "scripts" / ".cache"


@pytest.fixture(scope="module")
def bg():
    spec = importlib.util.spec_from_file_location("build_graph", SCRIPT)
    mod = importlib.util.module_from_spec(spec)
    sys.modules["build_graph"] = mod
    spec.loader.exec_module(mod)
    return mod


@pytest.fixture(scope="module")
def graph():
    return json.loads(GRAPH_FILE.read_text(encoding="utf-8"))


@pytest.fixture(scope="module")
def params():
    return json.loads(PARAMS_FILE.read_text(encoding="utf-8"))


def test_manning_rectangular_channel(bg):
    man = {"n": {"open": 0.02}, "width_m": {"narrow": 0.3}, "depth_m": {"narrow": 0.25},
           "min_slope": 0.003, "max_slope": 0.02}
    b, h = 0.3, 0.25
    r = b * h / (b + 2 * h)
    expected = (1 / 0.02) * b * h * r ** (2 / 3) * math.sqrt(0.01) * 1000
    assert bg.manning(man, "narrow", "open", 0.01) == pytest.approx(expected)
    # slope is clamped to [min_slope, max_slope]
    assert bg.manning(man, "narrow", "open", 0.0) == pytest.approx(expected * math.sqrt(0.003 / 0.01))
    assert bg.manning(man, "narrow", "open", 0.08) == pytest.approx(expected * math.sqrt(0.02 / 0.01))


def test_distribute_keeps_sum_and_clamps(bg):
    w = {"a": 0.0, "b": 1.0, "c": 10.0, "d": 100.0}
    out = bg.distribute(1000.0, w, 100.0, 600.0, 150.0)
    assert sum(out.values()) == pytest.approx(1000.0)
    assert all(100.0 - 1e-9 <= v <= 600.0 + 1e-9 for v in out.values())
    assert out["d"] == pytest.approx(600.0)


def test_expand_convex_square(bg):
    sq = [(0.0, 0.0), (10.0, 0.0), (10.0, 10.0), (0.0, 10.0)]
    ext = bg.expand_convex(sq, 1.0)
    assert ext[0] == pytest.approx((-1.0, -1.0))
    assert ext[2] == pytest.approx((11.0, 11.0))
    assert bg.polygon_area(ext) == pytest.approx(144.0)


def test_names(bg):
    assert bg.short_ru("улица Кабанбай батыра") == "Кабанбай батыра"
    assert bg.short_ru("проспект Достык") == "Достык"
    assert bg.short_kk("Қабанбай батыр көшесі") == "Қабанбай батыр"
    assert bg.name_key("улица Кабанбай Батыра") == bg.name_key("улица Кабанбай батыра")


def test_committed_graph_passes_self_check(bg, graph, params):
    summary = bg.self_check(graph)
    assert summary["nodes"] >= 20
    assert summary["outlets"]
    assert summary["aryks_osm"] >= 1
    meta = graph["meta"]
    assert meta["area"] == "pilot"
    assert meta["params_version"] == params["version"]
    assert meta["elevation_source"] in ("srtm30m", "synthetic")
    # catchment is the frame area times the share: rain is neither lost nor invented
    share = params["build"]["catchment"]["share"]
    assert summary["catchment_sum_m2"] == pytest.approx(meta["area_m2"] * share, rel=1e-5)


def test_committed_graph_format(graph):
    kinds = [f["properties"]["kind"] for f in graph["features"]]
    # stable order: nodes by order, then aryks and streets by id
    assert kinds == sorted(kinds, key=["node", "aryk", "street"].index)
    nodes = [f["properties"] for f in graph["features"] if f["properties"]["kind"] == "node"]
    assert [n["order"] for n in nodes] == list(range(len(nodes)))
    for kind in ("aryk", "street"):
        ids = [f["properties"]["id"] for f in graph["features"] if f["properties"]["kind"] == kind]
        assert ids == sorted(ids) and len(ids) == len(set(ids))
    node_ids = {n["id"] for n in nodes}
    for f in graph["features"]:
        p = f["properties"]
        if p["kind"] == "aryk":
            assert p["from"] in node_ids and p["to"] in node_ids
            assert p["source"] in ("osm", "generated")
            assert p["type"] in ("open", "pipe", "concreted")
            assert p["width_class"] in ("narrow", "medium", "wide")
            assert p["side"] in ("left", "right")
        if p["kind"] == "node":
            assert not (p["is_outlet"] and p["is_sink"])
            assert (p["outlet_capacity_lps"] > 0) == p["is_outlet"]
    assert "Малая" not in json.dumps(graph, ensure_ascii=False)  # the river is not an aryk


def test_streets_file_has_river(graph):
    streets = json.loads((DATA_DIR / "streets.geojson").read_text(encoding="utf-8"))
    kinds = {f["properties"]["kind"] for f in streets["features"]}
    assert kinds == {"street", "river"}


def _cached_queries(bg) -> bool:
    """True when every Overpass answer the pilot build needs is in scripts/.cache."""
    areas = json.loads((DATA_DIR / "areas.json").read_text(encoding="utf-8"))
    b = bg.Builder("pilot", areas, json.loads(PARAMS_FILE.read_text(encoding="utf-8")), offline=True)
    return all(bg._cache_path("overpass", q).exists() for q in (b.query(), b.buildings_query()))


@pytest.fixture(scope="module")
def buildings():
    return json.loads((DATA_DIR / "buildings.geojson").read_text(encoding="utf-8"))


def _rings(geom):
    polys = [geom["coordinates"]] if geom["type"] == "Polygon" else geom["coordinates"]
    return [(k, ring) for poly in polys for k, ring in enumerate(poly)]


def test_buildings_file_is_valid_geojson(bg, graph, buildings):
    assert buildings["type"] == "FeatureCollection"
    assert "ODbL" in buildings["meta"]["attribution"]
    assert buildings["meta"]["area"] == graph["meta"]["area"]
    feats = buildings["features"]
    assert len(feats) >= 100
    # basemap box = graph bbox (frame + margin) + ~160 m, as for streets.geojson
    w, s, e, n = graph["meta"]["bbox"]
    box = (w - 0.002, s - 0.0015, e + 0.002, n + 0.0015)
    for f in feats:
        assert f["type"] == "Feature"
        assert f["geometry"]["type"] in ("Polygon", "MultiPolygon")
        p = f["properties"]
        assert p["kind"] == "building"
        assert set(p) <= {"kind", "levels"}
        if "levels" in p:
            assert isinstance(p["levels"], (int, float)) and 0 < p["levels"] <= 100
        touches = False
        for k, ring in _rings(f["geometry"]):
            assert len(ring) >= 4 and ring[0] == ring[-1]
            assert len({tuple(c) for c in ring}) >= 3
            for lon, lat in ring:
                assert round(lon, 6) == lon and round(lat, 6) == lat
                touches |= box[0] <= lon <= box[2] and box[1] <= lat <= box[3]
            # RFC 7946: exterior counter-clockwise, holes clockwise
            area = bg.signed_area_ll([tuple(c) for c in ring])
            assert (area > 0) == (k == 0)
        assert touches, "building outside the basemap box"


def test_make_buildings_relation_and_filters(bg):
    sq = [(0.0, 0.0), (0.001, 0.0), (0.001, 0.001), (0.0, 0.001), (0.0, 0.0)]
    hole = [(0.0004, 0.0004), (0.0006, 0.0004), (0.0006, 0.0006), (0.0004, 0.0006), (0.0004, 0.0004)]
    geo = lambda cs: [{"lon": x, "lat": y} for x, y in cs]  # noqa: E731
    data = {"elements": [
        # clockwise closed way -> reoriented; levels "5"
        {"type": "way", "id": 2, "tags": {"building": "yes", "building:levels": "5"}, "geometry": geo(sq[::-1])},
        {"type": "way", "id": 3, "tags": {"building": "no"}, "geometry": geo(sq)},
        {"type": "way", "id": 4, "tags": {"building": "yes"}, "geometry": geo(sq[:3])},  # open way
        {"type": "way", "id": 5, "tags": {"building": "yes"}, "geometry": geo([(c[0] + 1, c[1]) for c in sq])},
        # relation: outer split into two ways, one hole
        {"type": "relation", "id": 1, "tags": {"building": "yes", "type": "multipolygon", "building:levels": "x"},
         "members": [{"type": "way", "role": "outer", "geometry": geo(sq[:3])},
                     {"type": "way", "role": "outer", "geometry": geo(sq[2:])},
                     {"type": "way", "role": "inner", "geometry": geo(hole)}]},
    ]}
    fc = bg.make_buildings(data, (-0.01, -0.01, 0.01, 0.01), "t")
    feats = fc["features"]
    assert len(feats) == 2  # building=no, open way and the far-away way are dropped
    way, rel = feats
    assert way["properties"] == {"kind": "building", "levels": 5}
    assert bg.signed_area_ll([tuple(c) for c in way["geometry"]["coordinates"][0]]) > 0
    assert rel["properties"] == {"kind": "building"}
    assert rel["geometry"]["type"] == "Polygon" and len(rel["geometry"]["coordinates"]) == 2
    assert bg.parse_levels({"building:levels": "2,5"}) == 2.5
    assert bg.parse_levels({"building:levels": "0"}) is None


def test_offline_rebuild_is_byte_identical(bg, tmp_path):
    if not _cached_queries(bg):
        pytest.skip("no raw-data cache (scripts/.cache): run build_graph.py once with network")
    out, sout, bout = tmp_path / "g.geojson", tmp_path / "s.geojson", tmp_path / "b.geojson"
    subprocess.run([sys.executable, str(SCRIPT), "--area", "pilot", "--offline", "--out", str(out),
                    "--streets-out", str(sout), "--buildings-out", str(bout)], check=True, capture_output=True)
    assert out.read_bytes() == GRAPH_FILE.read_bytes()
    assert sout.read_bytes() == (DATA_DIR / "streets.geojson").read_bytes()
    assert bout.read_bytes() == (DATA_DIR / "buildings.geojson").read_bytes()

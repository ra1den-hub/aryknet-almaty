"""Area registry and file layout (architecture §18.3)."""

from __future__ import annotations

import json

import pytest

from app import golden, paths


def test_pilot_files_live_in_their_area_folder():
    for name in ("aryk_graph.geojson", "streets.geojson", "buildings.geojson", "scenarios.json"):
        assert (paths.AREAS_DIR / "pilot" / name).is_file()
        assert not (paths.DATA_DIR / name).exists(), f"stale copy of {name} in data/"
    assert paths.GRAPH_FILE == paths.area_file("pilot", "aryk_graph.geojson")


def test_registry_order_and_default():
    ids = paths.area_ids()
    assert ids[0] == "pilot" == paths.default_area()
    assert "pilot" in paths.built_area_ids()
    assert "strict" in ids and not paths.is_built("strict")  # a frame without a graph


@pytest.mark.parametrize("bad", ["", "../pilot", "pilot/..", "PILOT", "/etc", "almaty", "pilot\x00"])
def test_area_file_refuses_unknown_ids(bad):
    with pytest.raises(paths.UnknownArea):
        paths.area_file(bad, "aryk_graph.geojson")


def test_area_file_refuses_unknown_names():
    with pytest.raises(ValueError):
        paths.area_file("pilot", "../model_params.json")


def test_golden_fails_without_pilot_graph(monkeypatch, tmp_path):
    """A missing area file is an error, never a silent golden without the pilot."""
    monkeypatch.setattr(golden, "GRAPH_FILE", tmp_path / "missing.geojson")
    with pytest.raises(SystemExit, match="missing pilot data file"):
        golden.build_cases()


def test_every_built_area_has_scenarios():
    for area in paths.built_area_ids():
        scenarios = json.loads(paths.area_file(area, "scenarios.json").read_text(encoding="utf-8"))
        assert [s["id"] for s in scenarios][:2] == ["clean_10", "clean_35"]

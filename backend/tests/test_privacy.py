"""privacy: faces and licence plates are blurred before a photo is encoded for Claude."""

from __future__ import annotations

import io
from pathlib import Path

import cv2
import numpy as np
import pytest
from fastapi.testclient import TestClient
from PIL import Image

from app import privacy
from app.photo_image import validate_and_sanitize

FIXTURE = Path(__file__).with_name("data") / "synthetic_face_plate.jpg"
DATA_PHOTOS = sorted((Path(__file__).resolve().parents[2] / "data" / "photos").glob("*.jpg"))


def _bgr(jpeg: bytes) -> np.ndarray:
    return cv2.imdecode(np.frombuffer(jpeg, np.uint8), cv2.IMREAD_COLOR)


def test_detectors_load():
    assert privacy.ready()


def test_face_and_plate_found_and_blurred():
    raw = FIXTURE.read_bytes()
    original = cv2.cvtColor(np.asarray(Image.open(io.BytesIO(raw)).convert("RGB")), cv2.COLOR_RGB2BGR)
    faces, plates = privacy.detect(original)
    assert len(faces) == 1 and len(plates) == 1

    out = validate_and_sanitize(raw)
    assert (out.faces_blurred, out.plates_blurred) == (1, 1)
    blurred = _bgr(out.jpeg)
    assert blurred.shape == original.shape
    # The detail inside each box is gone (a pixelated head can still look like "a face" to YuNet, so the
    # check is on the content, not on a second detection).
    for x, y, w, h in (*faces, *plates):
        before = cv2.Laplacian(cv2.cvtColor(original[y:y + h, x:x + w], cv2.COLOR_BGR2GRAY), cv2.CV_64F).var()
        after = cv2.Laplacian(cv2.cvtColor(blurred[y:y + h, x:x + w], cv2.COLOR_BGR2GRAY), cv2.CV_64F).var()
        assert after < before * 0.1


def test_rest_of_the_photo_is_kept():
    raw = FIXTURE.read_bytes()
    original = cv2.cvtColor(np.asarray(Image.open(io.BytesIO(raw)).convert("RGB")), cv2.COLOR_RGB2BGR)
    blurred = _bgr(validate_and_sanitize(raw).jpeg)
    # The aryk (lower right) is far from both boxes: only JPEG re-encoding noise there.
    h, w = original.shape[:2]
    corner = (slice(int(h * 0.7), h), slice(int(w * 0.75), w))
    diff = np.abs(original[corner].astype(int) - blurred[corner].astype(int)).mean()
    assert diff < 4


@pytest.mark.parametrize("path", DATA_PHOTOS, ids=lambda p: p.name)
def test_no_false_hits_on_aryk_photos(path):
    out = validate_and_sanitize(path.read_bytes())
    assert (out.faces_blurred, out.plates_blurred) == (0, 0)


def test_box_padding_is_clipped_to_the_image():
    assert privacy._pad((-5, -5, 20, 20), 100, 100) == (0, 0, 20, 20)
    assert privacy._pad((90, 90, 20, 20), 100, 100) == (85, 85, 15, 15)
    assert privacy._pad((200, 200, 10, 10), 100, 100) is None


def test_missing_model_refuses(monkeypatch, tmp_path):
    monkeypatch.setattr(privacy, "FACE_MODEL", tmp_path / "nope.onnx")
    monkeypatch.setattr(privacy, "_model_checked", False)
    monkeypatch.setattr(privacy, "_det", None)
    with pytest.raises(privacy.PrivacyUnavailable):
        validate_and_sanitize(FIXTURE.read_bytes())


def test_tampered_model_refuses(monkeypatch, tmp_path):
    bad = tmp_path / "yunet.onnx"
    bad.write_bytes(privacy.FACE_MODEL.read_bytes()[:-1] + b"\x00")
    monkeypatch.setattr(privacy, "FACE_MODEL", bad)
    monkeypatch.setattr(privacy, "_model_checked", False)
    monkeypatch.setattr(privacy, "_det", None)
    assert not privacy.ready()


def test_endpoint_503_when_detector_unavailable(monkeypatch, tmp_path):
    from app.main import app, get_photo_analyzer, photo_limiter

    class NeverCalled:
        async def analyze(self, jpeg, lang="ru"):  # pragma: no cover - must not be reached
            raise AssertionError("photo sent to Claude without blurring")

    monkeypatch.setattr(privacy, "FACE_MODEL", tmp_path / "nope.onnx")
    monkeypatch.setattr(privacy, "_model_checked", False)
    monkeypatch.setattr(privacy, "_det", None)
    photo_limiter.reset()
    app.dependency_overrides[get_photo_analyzer] = lambda: NeverCalled()
    try:
        with TestClient(app) as c:
            r = c.post("/analyze-photo", data={"consent": "true"},
                       files={"photo": ("a.jpg", FIXTURE.read_bytes(), "image/jpeg")},
                       headers={"Origin": "http://localhost:5173"})
    finally:
        app.dependency_overrides.pop(get_photo_analyzer, None)
        photo_limiter.reset()
    assert r.status_code == 503
    assert r.json()["detail"] == "photo_privacy_unavailable"

"""Live check of POST /analyze-photo against the real Claude API.

Runs only when a Claude key is set (ANTHROPIC_API_KEY or ARYKNET_ANTHROPIC_API_KEY; one request, a CC0 photo
from data/photos); otherwise skipped.
It checks the contract shape, not the model's judgement: quality is measured by scripts/eval_photos.py.
"""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from app import photo_ai
from app.main import app, photo_limiter
from app.paths import DATA_DIR
from app.schemas import PhotoAnalysisResponse

pytestmark = pytest.mark.skipif(photo_ai.api_key() is None,
                                reason=f"{photo_ai.API_KEY_ENV_HINT} is not set: live Claude check skipped")


def test_live_analyze_photo():
    photo_limiter.reset()
    photo = (DATA_DIR / "photos" / "p05.jpg").read_bytes()
    with TestClient(app) as client:
        r = client.post("/analyze-photo", data={"consent": "true", "lat": "43.2456", "lon": "76.9481"},
                        files={"photo": ("p05.jpg", photo, "image/jpeg")})
    assert r.status_code == 200, r.text
    body = PhotoAnalysisResponse.model_validate(r.json())
    assert body.source == "ai"
    assert body.location is not None and body.location.edge_id == "a_n008_n014_R"
    assert body.verdict == body.verdicts[0]

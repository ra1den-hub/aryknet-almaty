"""Faces and licence plates are blurred before a photo leaves the server (docs/SECURITY.md, "Фото").

blur_sensitive() runs on the already downscaled, upright RGB copy that photo_image makes, so no unblurred pixel
is ever re-encoded or sent to Claude. Detectors are ready-made and pretrained (no training on our data):
- faces: YuNet (OpenCV FaceDetectorYN, ONNX, MIT), vendored in app/models with a SHA-256 check;
- plates: OpenCV's haarcascade_russian_plate_number (the post-Soviet plate layout, which Kazakh plates share).

Thresholds lean to recall: a blurred patch of a puddle costs little, a face sent to a third party costs a lot.
If a detector cannot be loaded, PrivacyUnavailable is raised and the endpoint refuses (503) instead of
sending the photo unblurred.
"""

from __future__ import annotations

import hashlib
import threading
from dataclasses import dataclass
from pathlib import Path

import cv2
import numpy as np
from PIL import Image

MODELS_DIR = Path(__file__).with_name("models")
FACE_MODEL = MODELS_DIR / "face_detection_yunet_2023mar.onnx"
FACE_MODEL_SHA256 = "8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4"
PLATE_CASCADE = "haarcascade_russian_plate_number.xml"

# YuNet scores ~0.9 on clear faces. On data/photos (no people) its best false hit is 0.48 (leaves, water),
# so 0.55 keeps a margin and still catches small background faces (0.5+ in OpenCV's messi5 sample).
FACE_SCORE = 0.55
FACE_NMS = 0.3
PLATE_MIN_SIZE = (36, 12)  # px on the <=1568 px copy; smaller plates are unreadable anyway
# 4 already hits a patch of pavement in data/photos/p01.jpg; 5 keeps the plate in the test fixture.
PLATE_NEIGHBORS = 5
# YuNet's memory grows with the input area (peak RSS +~180 MB at 1568 px, +~130 MB at 640, measured): faces
# are searched on a copy at most this wide and the boxes scaled back. ~10 px there is ~25 px on the full copy.
FACE_INPUT_MAX = 640
# Grow each box before blurring: detectors hug the features and leave hair, ears or plate edges readable.
PAD = 0.25
# Pixelate to this many blocks across the box's long side, then blur the blocks' edges.
BLOCKS = 8


class PrivacyUnavailable(Exception):
    """A detector could not be loaded: the photo must not be sent (-> 503)."""


@dataclass(frozen=True)
class BlurReport:
    faces: int
    plates: int


Box = tuple[int, int, int, int]  # x, y, w, h

# One detector pair for the process, used under a lock: FaceDetectorYN / CascadeClassifier are not safe to
# share between threads, and one per thread would multiply the memory. Detection takes ~50-100 ms.
_detect_lock = threading.Lock()
_det: tuple[cv2.FaceDetectorYN, cv2.CascadeClassifier] | None = None
_model_checked = False
_model_lock = threading.Lock()


def _check_model() -> None:
    global _model_checked
    if _model_checked:
        return
    with _model_lock:
        if _model_checked:
            return
        try:
            digest = hashlib.sha256(FACE_MODEL.read_bytes()).hexdigest()
        except OSError as exc:
            raise PrivacyUnavailable("face model missing") from exc
        if digest != FACE_MODEL_SHA256:
            raise PrivacyUnavailable("face model checksum mismatch")
        _model_checked = True


def _detectors() -> tuple[cv2.FaceDetectorYN, cv2.CascadeClassifier]:
    """Called under _detect_lock."""
    global _det
    if _det is not None:
        return _det
    _check_model()
    try:
        face = cv2.FaceDetectorYN.create(str(FACE_MODEL), "", (320, 320), FACE_SCORE, FACE_NMS, 5000)
        plate = cv2.CascadeClassifier(cv2.data.haarcascades + PLATE_CASCADE)
    except cv2.error as exc:
        raise PrivacyUnavailable("detector failed to load") from exc
    if face is None or plate.empty():
        raise PrivacyUnavailable("detector failed to load")
    _det = (face, plate)
    return _det


def ready() -> bool:
    """Both detectors load in this thread (for /health and tests)."""
    try:
        with _detect_lock:
            _detectors()
    except PrivacyUnavailable:
        return False
    return True


def detect(bgr: np.ndarray) -> tuple[list[Box], list[Box]]:
    h, w = bgr.shape[:2]
    scale = min(1.0, FACE_INPUT_MAX / max(w, h))
    small = bgr if scale == 1.0 else cv2.resize(bgr, (round(w * scale), round(h * scale)),
                                                 interpolation=cv2.INTER_AREA)
    gray = cv2.equalizeHist(cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY))
    with _detect_lock:
        face_det, plate_det = _detectors()
        face_det.setInputSize((small.shape[1], small.shape[0]))
        _, found = face_det.detect(small)
        found_plates = plate_det.detectMultiScale(gray, scaleFactor=1.1, minNeighbors=PLATE_NEIGHBORS,
                                                  minSize=PLATE_MIN_SIZE)
    faces = [] if found is None else [tuple(int(round(v / scale)) for v in row[:4]) for row in found]
    plates = [tuple(int(v) for v in row) for row in found_plates]
    return faces, plates  # type: ignore[return-value]


def _pad(box: Box, w: int, h: int) -> Box | None:
    x, y, bw, bh = box
    dx, dy = int(bw * PAD), int(bh * PAD)
    x0, y0 = max(0, x - dx), max(0, y - dy)
    x1, y1 = min(w, x + bw + dx), min(h, y + bh + dy)
    if x1 - x0 < 2 or y1 - y0 < 2:
        return None
    return x0, y0, x1 - x0, y1 - y0


def _obscure(bgr: np.ndarray, box: Box) -> None:
    """Pixelate, then blur, in place: neither step alone is reliably irreversible on small regions."""
    x, y, w, h = box
    roi = bgr[y:y + h, x:x + w]
    scale = BLOCKS / max(w, h)
    small = cv2.resize(roi, (max(1, round(w * scale)), max(1, round(h * scale))), interpolation=cv2.INTER_AREA)
    blocky = cv2.resize(small, (w, h), interpolation=cv2.INTER_NEAREST)
    k = max(3, (min(w, h) // 4) | 1)
    bgr[y:y + h, x:x + w] = cv2.GaussianBlur(blocky, (k, k), 0)


def blur_sensitive(rgb: Image.Image) -> tuple[Image.Image, BlurReport]:
    """The image with every detected face and plate obscured, and how many of each were found."""
    bgr = cv2.cvtColor(np.asarray(rgb.convert("RGB")), cv2.COLOR_RGB2BGR)
    faces, plates = detect(bgr)
    h, w = bgr.shape[:2]
    for box in (*faces, *plates):
        padded = _pad(box, w, h)
        if padded is not None:
            _obscure(bgr, padded)
    out = Image.fromarray(cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)) if faces or plates else rgb
    return out, BlurReport(faces=len(faces), plates=len(plates))

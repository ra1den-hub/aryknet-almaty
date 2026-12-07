"""In-memory multipart/form-data reader for /analyze-photo.

Starlette's own form parser spools file parts larger than 1 MB to a temporary file on disk. Photos must
never touch the disk (docs/SECURITY.md), so this module feeds the request stream into the low-level
python-multipart parser and keeps every part in a bytearray with a hard per-part limit.
"""

from __future__ import annotations

from collections.abc import AsyncIterator
from dataclasses import dataclass, field

from python_multipart.exceptions import MultipartParseError
from python_multipart.multipart import MultipartParser, parse_options_header


class FormError(Exception):
    """Malformed or unexpected form data (-> 422)."""


class FormTooLarge(Exception):
    """A part or the whole body is over its limit (-> 413)."""


@dataclass
class Part:
    name: str
    filename: str | None
    data: bytearray = field(default_factory=bytearray)


@dataclass(frozen=True)
class FieldSpec:
    max_bytes: int
    is_file: bool = False


def boundary_of(content_type: str | None) -> bytes:
    ctype, params = parse_options_header(content_type or "")
    if ctype != b"multipart/form-data":
        raise FormError("expected multipart/form-data")
    boundary = params.get(b"boundary", b"")
    if not boundary or len(boundary) > 200:
        raise FormError("missing multipart boundary")
    return boundary


async def read_form(
    stream: AsyncIterator[bytes],
    content_type: str | None,
    fields: dict[str, FieldSpec],
    max_body: int,
) -> dict[str, Part]:
    """Parse the body into {name: Part}. Unknown or repeated field names are a FormError.

    A file field over its max_bytes, or a body over max_body, raises FormTooLarge as soon as the bytes
    arrive; nothing beyond the limit is kept.
    """
    boundary = boundary_of(content_type)
    parts: dict[str, Part] = {}
    current: dict[str, Part | None] = {"part": None}
    header_field = bytearray()
    header_value = bytearray()
    headers: dict[bytes, bytes] = {}
    state = {"too_large": False, "error": ""}

    def on_part_begin() -> None:
        headers.clear()
        current["part"] = None

    def on_header_field(data: bytes, start: int, end: int) -> None:
        header_field.extend(data[start:end])

    def on_header_value(data: bytes, start: int, end: int) -> None:
        header_value.extend(data[start:end])

    def on_header_end() -> None:
        headers[bytes(header_field).strip().lower()] = bytes(header_value).strip()
        header_field.clear()
        header_value.clear()

    def on_headers_finished() -> None:
        _, params = parse_options_header(headers.get(b"content-disposition", b""))
        name = params.get(b"name", b"").decode("utf-8", "replace")
        filename = params.get(b"filename")
        if name not in fields:
            state["error"] = state["error"] or "unexpected form field"
            return
        if name in parts:
            state["error"] = state["error"] or f"duplicate form field: {name}"
            return
        part = Part(name=name, filename=filename.decode("utf-8", "replace") if filename is not None else None)
        parts[name] = part
        current["part"] = part

    def on_part_data(data: bytes, start: int, end: int) -> None:
        part = current["part"]
        if part is None:
            return  # unknown/duplicate field: already an error, its bytes are dropped
        spec = fields[part.name]
        if len(part.data) + (end - start) > spec.max_bytes:
            if spec.is_file:
                state["too_large"] = True
            else:
                state["error"] = state["error"] or f"form field too long: {part.name}"
            current["part"] = None
            return
        part.data.extend(data[start:end])

    def on_part_end() -> None:
        current["part"] = None

    parser = MultipartParser(
        boundary,
        callbacks={
            "on_part_begin": on_part_begin,
            "on_header_field": on_header_field,
            "on_header_value": on_header_value,
            "on_header_end": on_header_end,
            "on_headers_finished": on_headers_finished,
            "on_part_data": on_part_data,
            "on_part_end": on_part_end,
        },
    )
    received = 0
    try:
        async for chunk in stream:
            received += len(chunk)
            if received > max_body:
                raise FormTooLarge
            parser.write(chunk)
            if state["too_large"]:
                raise FormTooLarge
        parser.finalize()
    except MultipartParseError as exc:
        raise FormError("malformed multipart body") from exc
    if state["too_large"]:
        raise FormTooLarge
    if state["error"]:
        raise FormError(state["error"])
    return parts

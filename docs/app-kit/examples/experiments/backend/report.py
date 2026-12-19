"""The experimenter's report: the JSON object the run-experiment skill asks for, cleaned.

The agent's reply is untrusted text, so every field is type-checked, trimmed and
capped here before it is stored, and the widgets can draw it without guarding each
value again. A field that does not fit is dropped, never the whole report.
"""

from __future__ import annotations

import json
import math
import re
from typing import Any

VERDICTS = ("supported", "refuted", "inconclusive")
BETTER = ("lower", "higher")
CHART_KINDS = ("line", "bar")
STEP_OUTCOMES = ("ok", "fail", "info")
IMAGE_ROLES = ("baseline", "variant", "evidence")

MAX_TITLE = 120
MAX_METHOD = 2000
MAX_RESULT = 4000
MAX_NEXT = 1000
MAX_LABEL = 80
MAX_UNIT = 16
MAX_DETAIL = 400
MAX_CAPTION = 200
MAX_METRICS = 8
MAX_CHARTS = 3
MAX_SERIES = 4
MAX_POINTS = 40
MAX_STEPS = 12
MAX_IMAGES = 8
MAX_FINDINGS = 6

#: The file name an image may have in the experiment's capture folder.
IMAGE_NAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,79}\.(?:png|jpe?g|webp|gif)$", re.I)


def _text(value: object, limit: int) -> str:
    return value.strip()[:limit] if isinstance(value, str) else ""


def _number(value: object) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    return float(value) if math.isfinite(value) else None


def _choice(value: object, allowed: tuple[str, ...], default: str) -> str:
    text = value.strip().lower() if isinstance(value, str) else ""
    return text if text in allowed else default


def _list(value: object, limit: int) -> list[Any]:
    return value[:limit] if isinstance(value, list) else []


def _metrics(value: object) -> list[dict[str, Any]]:
    metrics = []
    for item in _list(value, MAX_METRICS):
        if not isinstance(item, dict):
            continue
        name = _text(item.get("name"), MAX_LABEL)
        baseline, variant = _number(item.get("baseline")), _number(item.get("variant"))
        if not name or (baseline is None and variant is None):
            continue
        metrics.append(
            {
                "name": name,
                "unit": _text(item.get("unit"), MAX_UNIT),
                "baseline": baseline,
                "variant": variant,
                "better": _choice(item.get("better"), BETTER, "lower"),
            }
        )
    return metrics


def _charts(value: object) -> list[dict[str, Any]]:
    charts = []
    for item in _list(value, MAX_CHARTS):
        if not isinstance(item, dict):
            continue
        labels = [_text(label, MAX_LABEL) for label in _list(item.get("labels"), MAX_POINTS)]
        series = []
        for line in _list(item.get("series"), MAX_SERIES):
            if not isinstance(line, dict):
                continue
            values = [_number(v) for v in _list(line.get("values"), MAX_POINTS)]
            if any(v is not None for v in values):
                series.append({"name": _text(line.get("name"), MAX_LABEL), "values": values})
        if not series:
            continue
        points = max(len(s["values"]) for s in series)
        charts.append(
            {
                "title": _text(item.get("title"), MAX_LABEL),
                "unit": _text(item.get("unit"), MAX_UNIT),
                "kind": _choice(item.get("kind"), CHART_KINDS, "line"),
                "labels": (labels + [""] * points)[:points],
                "series": series,
            }
        )
    return charts


def _steps(value: object) -> list[dict[str, str]]:
    steps = []
    for item in _list(value, MAX_STEPS):
        if isinstance(item, dict) and _text(item.get("label"), MAX_LABEL):
            steps.append(
                {
                    "label": _text(item.get("label"), MAX_LABEL),
                    "detail": _text(item.get("detail"), MAX_DETAIL),
                    "outcome": _choice(item.get("outcome"), STEP_OUTCOMES, "info"),
                }
            )
    return steps


def declared_images(value: object) -> list[dict[str, str]]:
    """The images the agent says it saved, by file name; the files are checked later."""
    images: list[dict[str, str]] = []
    for item in _list(value, MAX_IMAGES):
        if not isinstance(item, dict):
            continue
        name = _text(item.get("file"), 100)
        if not IMAGE_NAME_RE.fullmatch(name) or any(i["file"] == name for i in images):
            continue
        images.append(
            {
                "file": name,
                "caption": _text(item.get("caption"), MAX_CAPTION),
                "role": _choice(item.get("role"), IMAGE_ROLES, "evidence"),
            }
        )
    return images


def _findings(value: object) -> list[str]:
    return [f for f in (_text(v, MAX_DETAIL) for v in _list(value, MAX_FINDINGS)) if f]


def empty_report(result: str = "") -> dict[str, Any]:
    return {
        "verdict": "inconclusive",
        "title": "",
        "confidence": None,
        "method": "",
        "result": result[:MAX_RESULT],
        "next": "",
        "findings": [],
        "metrics": [],
        "charts": [],
        "steps": [],
        "images": [],
    }


def clean_report(data: dict[str, Any]) -> dict[str, Any]:
    confidence = _number(data.get("confidence"))
    return {
        "verdict": _choice(data.get("verdict"), VERDICTS, "inconclusive"),
        "title": _text(data.get("title"), MAX_TITLE),
        "confidence": None if confidence is None else round(min(max(confidence, 0.0), 100.0)),
        "method": _text(data.get("method"), MAX_METHOD),
        "result": _text(data.get("result"), MAX_RESULT),
        "next": _text(data.get("next"), MAX_NEXT),
        "findings": _findings(data.get("findings")),
        "metrics": _metrics(data.get("metrics")),
        "charts": _charts(data.get("charts")),
        "steps": _steps(data.get("steps")),
        "images": declared_images(data.get("images")),
    }


def parse_reply(reply: str) -> dict[str, Any]:
    """The cleaned report; ``inconclusive`` with the whole reply as the result when
    no report decodes.

    The skill asks for one JSON object at the end, so the scan starts at the last
    ``{`` and walks back until an object with a ``verdict`` decodes.
    """
    decoder = json.JSONDecoder()
    starts = [i for i, ch in enumerate(reply) if ch == "{"][-400:]
    for start in reversed(starts):
        try:
            data, _end = decoder.raw_decode(reply, start)
        except ValueError:
            continue
        if isinstance(data, dict) and "verdict" in data:
            return clean_report(data)
    return empty_report(reply.strip())

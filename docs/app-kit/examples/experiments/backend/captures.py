"""Experiment imagery: the folder an experiment saves screenshots and figures in.

Each experiment gets ``<data_dir>/captures/<project>/<experiment id>/``. The
experimenter is told to save its images there, and when the turn ends only the
files in that one folder are collected: a plain file (never a link), named as
:data:`report.IMAGE_NAME_RE` allows, at most :data:`MAX_IMAGE_BYTES`, whose first
bytes are a PNG, JPEG, WebP or GIF header. A path the agent writes in its reply is
never opened, so a reply cannot point the app at another file on disk.
"""

from __future__ import annotations

import os
import shutil
import stat
from pathlib import Path
from typing import Any

from .report import IMAGE_NAME_RE, MAX_IMAGES

MAX_IMAGE_BYTES = 5 * 1024 * 1024
_SIGNATURES: tuple[tuple[bytes, int, str], ...] = (
    (b"\x89PNG\r\n\x1a\n", 0, "image/png"),
    (b"\xff\xd8\xff", 0, "image/jpeg"),
    (b"GIF87a", 0, "image/gif"),
    (b"GIF89a", 0, "image/gif"),
)


def root(data_dir: Path | None) -> Path | None:
    return None if data_dir is None else Path(data_dir) / "captures"


def folder(data_dir: Path | None, project: str, experiment_id: str) -> Path | None:
    base = root(data_dir)
    return None if base is None else base / project / experiment_id


def prepare(path: Path | None) -> None:
    if path is not None:
        path.mkdir(parents=True, exist_ok=True)


def content_type(head: bytes) -> str | None:
    """The image type *head* starts with, or ``None`` for anything else."""
    if head[:4] == b"RIFF" and head[8:12] == b"WEBP":
        return "image/webp"
    for magic, offset, kind in _SIGNATURES:
        if head[offset : offset + len(magic)] == magic:
            return kind
    return None


def _open_image(path: Path) -> tuple[int, str] | None:
    """``(file descriptor, content type)`` for a plain image file, else ``None``."""
    flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_BINARY", 0)
    try:
        fd = os.open(path, flags)
    except OSError:
        return None
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or not 0 < info.st_size <= MAX_IMAGE_BYTES:
            raise OSError("not an image file")
        kind = content_type(os.read(fd, 16))
        os.lseek(fd, 0, os.SEEK_SET)
        if kind is None:
            raise OSError("not an image file")
    except OSError:
        os.close(fd)
        return None
    return fd, kind


def collect(path: Path | None, declared: list[dict[str, str]]) -> list[dict[str, str]]:
    """The images in *path*: the declared ones first, in order, then any other the
    agent saved, each with its content type. A declared file that is missing or is
    not an image is left out."""
    if path is None or not path.is_dir() or path.is_symlink():
        return []
    try:
        names = sorted(entry.name for entry in os.scandir(path))
    except OSError:
        names = []
    listed = [dict(item) for item in declared]
    listed += [
        {"file": n, "caption": "", "role": "evidence"}
        for n in names
        if IMAGE_NAME_RE.fullmatch(n) and all(n != item["file"] for item in declared)
    ]
    images: list[dict[str, str]] = []
    for item in listed:
        if len(images) >= MAX_IMAGES:
            break
        opened = _open_image(path / item["file"])
        if opened is None:
            continue
        fd, kind = opened
        os.close(fd)
        images.append({**item, "type": kind})
    return images


def read(path: Path | None, name: str) -> tuple[bytes, str] | None:
    """The bytes and content type of image *name* in *path*, or ``None``."""
    if path is None or not IMAGE_NAME_RE.fullmatch(name):
        return None
    opened = _open_image(path / name)
    if opened is None:
        return None
    fd, kind = opened
    with os.fdopen(fd, "rb") as handle:
        return handle.read(MAX_IMAGE_BYTES), kind


def remove(path: Path | None) -> None:
    """Delete an experiment's capture folder, when it sits under a capture root."""
    if path is not None and path.parent.parent.name == "captures" and not path.is_symlink():
        shutil.rmtree(path, ignore_errors=True)


def remove_dropped(data_dir: Path | None, project: str, kept: list[dict[str, Any]]) -> None:
    """Delete the capture folders of this project's experiments that are no longer kept."""
    base = folder(data_dir, project, "x")
    if base is None or not base.parent.is_dir():
        return
    ids = {e.get("id") for e in kept}
    for entry in os.scandir(base.parent):
        if entry.name not in ids and entry.is_dir(follow_symlinks=False):
            remove(Path(entry.path))

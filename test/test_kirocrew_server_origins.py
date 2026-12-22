"""The origins ``server.json`` may let frame the portal (``kirocrew_server.origins``)."""

from __future__ import annotations

from pathlib import Path

import pytest
from kirocrew_server_helpers import raw_config

from kiro_crew.kirocrew_server.config import ConfigError, parse_config
from kiro_crew.kirocrew_server.origins import (
    MAX_ORIGINS,
    OriginError,
    normalize_origin,
    normalize_origin_list,
)


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("https://console.example.com", "https://console.example.com"),
        ("HTTPS://Console.Example.COM", "https://console.example.com"),
        ("https://console.example.com/", "https://console.example.com"),
        ("https://console.example.com:443", "https://console.example.com"),
        ("https://console.example.com:8443", "https://console.example.com:8443"),
        ("http://localhost:3000", "http://localhost:3000"),
        ("http://127.0.0.1:80", "http://127.0.0.1"),
        ("  https://a-b.example.io  ", "https://a-b.example.io"),
    ],
)
def test_an_origin_is_normalised_to_what_a_browser_sends(raw: str, expected: str) -> None:
    assert normalize_origin(raw) == expected


@pytest.mark.parametrize(
    "raw",
    [
        "",
        "console.example.com",
        "http://console.example.com",
        "https://*.example.com",
        "https://console.example.com/app",
        "https://console.example.com/?x=1",
        "https://user@console.example.com",
        "https://[::1]:8443",
        "https://-bad.example.com",
        "https://console..example.com",
        "https://console.example.com:0",
        "https://console.example.com:70000",
        "ftp://console.example.com",
        "javascript:alert(1)",
        "https://" + "a" * 300 + ".com",
        42,
        None,
    ],
)
def test_an_origin_that_is_not_exact_https_is_refused(raw: object) -> None:
    with pytest.raises(OriginError):
        normalize_origin(raw)


def test_an_origin_list_dedupes_and_is_bounded() -> None:
    assert normalize_origin_list(["https://a.test", "HTTPS://A.TEST/", "https://b.test"]) == [
        "https://a.test",
        "https://b.test",
    ]
    with pytest.raises(OriginError):
        normalize_origin_list([f"https://h{i}.test" for i in range(MAX_ORIGINS + 1)])
    with pytest.raises(OriginError):
        normalize_origin_list("https://a.test")


def test_the_config_reads_the_origins_and_refuses_a_bad_one(tmp_path: Path) -> None:
    embed = {"allowed_origins": ["HTTPS://Console.Example.com/"]}
    config = parse_config(raw_config(embed=embed), tmp_path)
    assert config.embed.allowed_origins == ("https://console.example.com",)
    with pytest.raises(ConfigError, match="embed.allowed_origins"):
        parse_config(raw_config(embed={"allowed_origins": ["https://*.example.com"]}), tmp_path)

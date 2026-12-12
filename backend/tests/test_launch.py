"""Mode selection must not make an unauthenticated desktop app public."""

import sys

import pytest

from app import ai, cli, main


@pytest.mark.parametrize(
    "flags",
    [
        ["--local", "--server"],
        ["--local", "--lan", "192.168.1.5/24"],
        ["--local", "--host", "0.0.0.0"],
    ],
)
def test_local_conflicts(monkeypatch, flags):
    monkeypatch.delenv("DOCPROC_CONTAINER", raising=False)
    monkeypatch.setattr(sys, "argv", ["run.py", *flags])
    with pytest.raises(SystemExit) as exc:
        cli.serve()
    assert exc.value.code == 2


@pytest.mark.parametrize(
    "flags,expected",
    [
        (["--local"], False),
        (["--server"], True),
        ([], True),
    ],
)
def test_container_mode_selection(monkeypatch, flags, expected):
    monkeypatch.setenv("DOCPROC_CONTAINER", "1")
    monkeypatch.setenv("HOST", "0.0.0.0")
    monkeypatch.setenv("SERVER", "1" if not expected else "0")
    monkeypatch.setattr(sys, "argv", ["run.py", "--no-browser", *flags])
    seen = []
    monkeypatch.setattr(main.app, "add_middleware", lambda *a, **kw: seen.append(kw))
    monkeypatch.setattr(cli.uvicorn.Server, "run", lambda self: None)
    cli.serve()
    assert ai.server_mode() == expected
    assert main.config()["container"]
    if not expected:
        assert seen == [{"allowed_hosts": ["localhost", "127.0.0.1"]}]


def test_container_ollama_is_limited_to_host_and_service(monkeypatch):
    cfg = ai.Settings(url="http://host.docker.internal:11434/v1", provider="personal")
    monkeypatch.delenv("DOCPROC_CONTAINER", raising=False)
    monkeypatch.delenv("SERVER", raising=False)
    with pytest.raises(ValueError):
        ai.endpoint(cfg)
    monkeypatch.setenv("DOCPROC_CONTAINER", "1")
    assert ai.endpoint(cfg) == cfg.url
    for other in (
        "http://host.docker.internal:8000/v1",
        "http://host.docker.internal:11434/other",
    ):
        with pytest.raises(ValueError):
            ai.endpoint(cfg.model_copy(update={"url": other}))
    monkeypatch.setenv("SERVER", "1")
    monkeypatch.setenv("AI_URL", "")
    with pytest.raises(ValueError):
        ai.endpoint(cfg)
    monkeypatch.setenv("AI_URL", cfg.url)
    monkeypatch.setenv("AI_HOSTS", "host.docker.internal")
    assert ai.endpoint(ai.server_settings()) == cfg.url

"""Contract checks use an HTTP transport without sending any data off the host."""

import json

import httpx
import pytest

from app import ai


@pytest.fixture
def endpoint(monkeypatch):
    monkeypatch.delenv("SERVER", raising=False)
    return ai.Settings(
        url="http://127.0.0.1:9881/v1", model="test", key="fake-local-test"
    )


def mock_provider(monkeypatch, handler):
    client = httpx.Client
    monkeypatch.setattr(
        ai.httpx,
        "Client",
        lambda **kw: client(transport=httpx.MockTransport(handler), **kw),
    )


def test_chat_compatible_provider(endpoint, monkeypatch):
    calls = []

    def handler(req):
        calls.append(req.url.path)
        assert req.headers["authorization"] == "Bearer fake-local-test"
        if req.url.path == "/v1/models":
            return httpx.Response(200, json={"data": [{"id": "test"}]})
        assert req.url.path == "/v1/chat/completions"
        body = json.loads(req.content)
        assert "test" == body["model"]
        assert body["messages"][-1] == {"role": "user", "content": "Параметр 123"}
        assert "Исправь время" in body["messages"][0]["content"]
        return httpx.Response(
            200,
            json={
                "choices": [
                    {"message": {"content": "<think>Скрыть</think>\n**Параметр 123**"}}
                ]
            },
        )

    mock_provider(monkeypatch, handler)
    assert ai.call(endpoint) == ["test"]
    rule = ai.Flow(
        inputs=[dict(doc="a" * 32, block=0)],
        target=0,
        rule="custom",
        instruction="Исправь время",
    )
    warnings = []
    assert (
        ai.transform(endpoint, rule, "Параметр 123", warnings, "Заголовок")
        == "Параметр 123"
    )
    assert warnings == [] and len(calls) == 2


def test_invalid_models_address_has_no_chat_retry(endpoint, monkeypatch):
    methods = []

    def handler(req):
        methods.append(req.method)
        return httpx.Response(400)

    mock_provider(monkeypatch, handler)
    with pytest.raises(ValueError):
        ai.call(endpoint)
    assert methods == ["GET"]

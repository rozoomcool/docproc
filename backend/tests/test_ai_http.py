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
    assert "отключение рассуждений" in warnings[0] and len(calls) == 2


def test_invalid_models_address_has_no_chat_retry(endpoint, monkeypatch):
    methods = []

    def handler(req):
        methods.append(req.method)
        return httpx.Response(400)

    mock_provider(monkeypatch, handler)
    with pytest.raises(ValueError):
        ai.call(endpoint)
    assert methods == ["GET"]


def test_local_model_disables_reasoning_and_never_invents_object_placeholders(
    monkeypatch,
):
    cfg = ai.Settings(url="http://127.0.0.1:11434/v1", model="qwen3:8b")

    def handler(req):
        body = json.loads(req.content)
        assert body["reasoning_effort"] == "none"
        assert "[[OBJ:" not in body["messages"][0]["content"]
        return httpx.Response(
            200, json={"choices": [{"message": {"content": "[[OBJ:3]]"}}]}
        )

    mock_provider(monkeypatch, handler)
    flow = ai.Flow(inputs=[dict(doc="a" * 32, block=0)], target=0, rule="merge")
    with pytest.raises(ValueError, match="посторонние метки"):
        ai.transform(cfg, flow, "К-0003 Описание", [], "Заголовок")


def test_common_numeric_suffix_cannot_hide_lost_code(endpoint, monkeypatch):
    def reply(cfg, messages):
        assert "К-0003" in messages[0]["content"]
        return "Р-0003 Запись сверена."

    monkeypatch.setattr(ai, "call", reply)
    flow = ai.Flow(inputs=[dict(doc="a" * 32, block=0)], target=0, rule="merge")
    warnings = []
    ai.transform(endpoint, flow, "Р-0003 Запись. К-0003 Дата.", warnings, "Сводка")
    assert any("К-0003" in warning for warning in warnings)

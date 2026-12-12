"""DeepSeek over a LAN page, without credentials or network access."""

import base64
import json

import httpx
import pytest
from fastapi.testclient import TestClient
from nacl.public import Box, PrivateKey, PublicKey

from app import ai, keybox, main


def encrypted(recipient, action="test", url="http://api.deepseek.com/v1"):
    key = PrivateKey.generate()
    recipient_key = PublicKey(base64.b64decode(recipient))
    message = json.dumps([action, url, "Bearer fake-test-key"]).encode()
    encrypted = Box(key, recipient_key).encrypt(message)
    return {
        "provider": "personal",
        "model": "deepseek-flash",
        "url": url,
        "key_box": {
            "recipient": recipient,
            "sender": base64.b64encode(bytes(key.public_key)).decode(),
            "nonce": base64.b64encode(encrypted.nonce).decode(),
            "ciphertext": base64.b64encode(encrypted.ciphertext).decode(),
        },
    }


def test_one_time_key_binding(monkeypatch):
    cfg = ai.Settings(**encrypted(keybox.issue("a")["recipient"]))
    with pytest.raises(ValueError):
        ai.job_settings(cfg, "b", "test")
    assert (
        ai.job_settings(cfg, "a", "test").key.get_secret_value()
        == "Bearer fake-test-key"
    )
    with pytest.raises(ValueError):
        ai.job_settings(cfg, "a", "test")
    for action, url in [("run", cfg.url), ("test", "https://api.openai.com/v1")]:
        cfg = ai.Settings(**encrypted(keybox.issue("a")["recipient"]))
        cfg.url = url
        with pytest.raises(ValueError):
            ai.job_settings(cfg, "a", action)
    cfg = ai.Settings(**encrypted(keybox.issue("a")["recipient"]))
    now = keybox.time.monotonic()
    monkeypatch.setattr(keybox.time, "monotonic", lambda: now + 61)
    with pytest.raises(ValueError, match="истёк"):
        ai.job_settings(cfg, "a", "test")


def test_lan_models_and_connection_with_encrypted_key(tmp_path, monkeypatch):
    monkeypatch.setattr(main, "DATA", tmp_path)
    monkeypatch.setenv("SERVER", "1")
    monkeypatch.setenv("AI_HOSTS", "127.0.0.1,api.deepseek.com")
    monkeypatch.setenv("AI_KEY", "do-not-share")
    monkeypatch.setenv("TEST_USERS", "1")
    monkeypatch.setenv("SUPABASE_URL", "")
    calls = []

    def provider(req):
        calls.append(str(req.url))
        assert req.headers["authorization"] == "Bearer fake-test-key"
        if req.method == "GET":
            return httpx.Response(200, json={"data": [{"id": "deepseek-flash"}]})
        assert json.loads(req.content)["thinking"]["type"] == "disabled"
        return httpx.Response(
            200, json={"choices": [{"message": {"content": "Готово"}}]}
        )

    with TestClient(main.app, base_url="http://192.168.1.10:8732") as c:
        assert c.post("/api/ai-key", json={}).status_code == 401
        _, email, password = (
            next(tmp_path.glob("*.tsv")).read_text().splitlines()[1].split("\t")
        )
        auth = c.post("/api/login", json={"email": email, "password": password}).json()
        c.headers["Authorization"] = "Bearer " + auth["token"]
        client = httpx.Client
        monkeypatch.setattr(
            ai.httpx,
            "Client",
            lambda **kw: client(transport=httpx.MockTransport(provider), **kw),
        )
        for action in ("models", "test"):
            recipient = c.post("/api/ai-key", json={}).json()["recipient"]
            body = encrypted(recipient, action)
            response = c.post("/api/" + action, json=body)
            assert response.status_code == 200
            assert (
                "fake-test-key" not in response.text
                and "do-not-share" not in response.text
            )
            if action == "models":
                assert response.json() == ["deepseek-flash"]
            else:
                assert response.json()["answer"] == "Готово"
            assert c.post("/api/" + action, json=body).status_code == 400
        assert calls == [
            "https://api.deepseek.com/v1/models",
            "https://api.deepseek.com/v1/chat/completions",
        ]
        assert b"fake-test-key" not in (tmp_path / "app.sqlite").read_bytes()


def test_deepseek_upgrade_cannot_change_host_policy(monkeypatch):
    monkeypatch.setenv("SERVER", "1")
    cfg = ai.Settings(
        provider="personal", url="http://api.deepseek.com/chat/completions"
    )
    monkeypatch.setenv("AI_HOSTS", "127.0.0.1")
    with pytest.raises(ValueError):
        ai.endpoint(cfg)
    monkeypatch.setenv("AI_HOSTS", "api.deepseek.com")
    assert ai.endpoint(cfg) == "https://api.deepseek.com"
    for url in [
        "http://api.deepseek.com.example.org",
        "http://example.org",
        "http://api.deepseek.com:8080",
        "http://api.deepseek.com@other.example",
        "http://other.example@api.deepseek.com",
    ]:
        cfg.url = url
        with pytest.raises(ValueError):
            ai.endpoint(cfg)


@pytest.mark.parametrize("status", [401, 402, 403, 429])
def test_deepseek_failure_shows_provider_status_without_secrets(status, monkeypatch):
    monkeypatch.delenv("SERVER", raising=False)
    monkeypatch.setattr(ai.time, "sleep", lambda n: None)
    monkeypatch.setattr(
        ai.httpx.Client,
        "get",
        lambda *a, **kw: httpx.Response(status, text="never-echo"),
    )
    with pytest.raises(ValueError, match=str(status)) as err:
        ai.call(ai.Settings(url="https://api.deepseek.com", key="fake-test-key"))
    assert "never-echo" not in str(err.value)

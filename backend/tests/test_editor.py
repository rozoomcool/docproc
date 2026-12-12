import time
from io import BytesIO

import pytest
from docx import Document
from fastapi.testclient import TestClient

from app import ai, main

samples = main.STATIC / "samples"
A, B, T = [
    samples / (i + ".docx") for i in ("Техническое задание", "Регламент", "Руководство")
]
alice = {"X-Workspace": "a" * 64}
bob = {"X-Workspace": "b" * 64}


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(main, "DATA", tmp_path)
    monkeypatch.delenv("SERVER", raising=False)
    with TestClient(main.app, headers=alice) as c:
        yield c


def result(response):
    assert response.is_success, response.text
    return response.json()


def create(c):
    team = result(c.post("/api/teams", json={"name": "Работа"}))["id"]
    key = result(c.post("/api/teams/" + team + "/invite"))["code"]
    pid = result(c.post("/api/projects", json={"name": "Документы", "team": team}))[
        "id"
    ]
    return pid, key


def test_access_and_conflict(client):
    c = client
    assert result(c.get("/api/home"))["teams"][0]["name"] == "Личная команда"
    assert len(result(c.get("/api/home"))["teams"]) == 1
    pid, key = create(c)
    url = "/api/projects/" + pid
    assert c.get(url, headers=bob).status_code == 403
    result(c.post("/api/join", json={"code": key}, headers=bob))
    assert (
        c.post(
            "/api/join", json={"code": key}, headers={"X-Workspace": "c" * 64}
        ).status_code
        >= 400
    )
    old = result(c.get(url))
    old["sheets"] = [{"id": "s", "name": "Рабочая"}]
    result(c.put(url, json=old))
    assert c.put(url, json=old, headers=bob).status_code == 409
    assert result(c.get(url, headers=bob))["sheets"][0]["name"] == "Рабочая"
    assert (
        c.get(
            "/api/docs", headers={"X-Workspace": "c" * 64, "X-Project": pid}
        ).status_code
        == 403
    )


def test_graph(client, monkeypatch):
    c = client
    pid, _ = create(c)
    c.headers["X-Project"] = pid

    def upload(path):
        return result(
            c.post("/api/docs", files={"file": (path.name, path.read_bytes())})
        )["id"]

    a, b, t = map(upload, [A, B, T])
    nodes = [
        dict(id="a", kind="block", doc=a, block=1),
        dict(id="b", kind="block", doc=b, block=1),
        dict(id="x", kind="transform", rule="custom", instruction="Этап 1"),
        dict(id="y", kind="transform", rule="short"),
    ]
    edges = [
        dict(id="1", source="b", target="output", section=0),
        dict(id="2", source="a", target="x"),
        dict(id="3", source="x", target="y"),
        dict(id="4", source="y", target="output", section=0),
    ]
    sheet = dict(id="s", name="Проверка", template=t, nodes=nodes, edges=edges)
    url = "/api/projects/" + pid
    state = result(c.get(url))
    state.update(docs=[a, b], sheets=[sheet, {"id": "other", "name": "Другой"}])
    calls = []

    def transform(cfg, flow, s, *args):
        calls.append((flow.rule, s))
        return flow.rule + " " + s

    monkeypatch.setattr(ai, "transform", transform)

    def run():
        saved = result(c.put(url, json=state))
        state.update(rev=saved["rev"])
        job = result(c.post("/api/run", json={"sheet": "s", "rev": state["rev"]}))
        for _ in range(120):
            row = result(c.get("/api/jobs"))[0]
            if row["state"] in ("done", "error"):
                break
            time.sleep(0.025)
        assert row["state"] == "done", row
        assert row["sheet"] == "s"
        response = c.get("/api/jobs/" + job["id"])
        return Document(BytesIO(response.content))

    out = run()
    assert [r for r, _ in calls] == ["custom", "short"] and calls[1][1].startswith(
        "custom "
    )
    assert len(out.inline_shapes) == len(out.tables) == 1
    assert out.paragraphs[1].text == "Введение"
    assert any(p.text.startswith("short custom ") for p in out.paragraphs)
    sheet.update(mode="template", template=t)
    edges[0]["figures"] = False
    out = run()
    assert len(out.inline_shapes) == 0
    text = " ".join(p.text for p in out.paragraphs)
    assert text.index("short custom") < text.index("Убедитесь")
    assert "Рисунок 1 –" not in text
    sheet["manual_order"] = True
    assert result(c.get(url))["sheets"][0]["manual_order"] is False
    text = " ".join(p.text for p in run().paragraphs)
    assert text.index("Убедитесь") < text.index("short custom")
    assert result(c.get(url))["sheets"][0]["manual_order"] is True
    edges[0], edges[3] = edges[3], edges[0]
    text = " ".join(p.text for p in run().paragraphs)
    assert text.index("short custom") < text.index("Убедитесь")
    edges.append(dict(id="5", source="y", target="x"))
    assert c.put(url, json=state).status_code == 400


def test_template_required_before_adding_nodes(client):
    pid, _ = create(client)
    url = "/api/projects/" + pid
    state = result(client.get(url))
    sheet = dict(id="s", name="Сборка", mode="template", manual_order=True)
    state["sheets"] = [sheet]
    state.update(rev=result(client.put(url, json=state))["rev"])
    sheet["nodes"] = [dict(id="mix", kind="transform")]
    response = client.put(url, json=state)
    assert response.status_code == 400
    assert "итоговый DOCX" in response.text
    assert not result(client.get(url))["sheets"][0]["nodes"]


def test_server_login(client, monkeypatch):
    monkeypatch.setenv("SERVER", "1")
    assert client.get("/api/home").status_code == 401
    from app.users import provision

    provision(main.DATA, 3)
    credentials = main.DATA / "Участники_01-03.tsv"
    name, email, key = (
        credentials.read_text(encoding="utf-8-sig").splitlines()[1].split("\t")
    )
    provision(main.DATA, 3)
    form = dict(email=email, password=key)
    assert client.post("/api/register", json=form).status_code in (404, 405)
    token = result(client.post("/api/login", json=form))["token"]
    headers = {"Authorization": "Bearer " + token}
    assert result(client.get("/api/home", headers=headers))["name"] == name
    result(client.post("/api/logout", headers=headers))
    assert client.get("/api/home", headers=headers).status_code == 401
    assert result(client.post("/api/login", json=form))["token"] != token


def test_delete_and_unauthorized_websocket(client):
    from starlette.websockets import WebSocketDisconnect

    c = client
    pid, invite = create(c)
    with pytest.raises(WebSocketDisconnect):
        with c.websocket_connect(
            "/api/live/" + pid, headers={"origin": "http://testserver"}
        ) as ws:
            ws.send_json({"workspace": bob["X-Workspace"]})
            ws.receive_json()
    result(c.post("/api/join", json={"code": invite}, headers=bob))
    c.headers["X-Project"] = pid
    doc = result(c.post("/api/docs", files={"file": (A.name, A.read_bytes())}))
    link = "/api/docs/" + doc["id"]
    assert c.get(link, headers={"X-Workspace": "d" * 64}).status_code == 403
    url = "/api/projects/" + pid
    body = result(c.get(url))
    body.update(
        docs=[doc["id"]],
        sheets=[
            dict(
                id="s",
                name="Проверка",
                template=result(
                    c.post("/api/docs", files={"file": (T.name, T.read_bytes())})
                )["id"],
                nodes=[dict(id="n", kind="block", doc=doc["id"])],
                edges=[dict(id="e", source="n", target="output")],
            )
        ],
    )
    result(c.put(url, json=body))
    assert c.post("/api/run", json={"rev": 0, "sheet": "s"}).status_code == 409
    result(c.delete(link))
    state = result(c.get(url, headers=bob))
    assert (
        state["docs"]
        == state["sheets"][0]["nodes"]
        == state["sheets"][0]["edges"]
        == []
    )


def test_supabase_auth_and_private_channel(client, monkeypatch):
    import httpx

    from app import workspace

    monkeypatch.setenv("SERVER", "1")
    monkeypatch.setenv("SUPABASE_URL", "https://example.test")
    monkeypatch.setenv("SUPABASE_PUBLISHABLE_KEY", "public-test")
    monkeypatch.setenv("SUPABASE_SECRET_KEY", "sb_secret_test")

    def user(url, headers, **kwargs):
        assert url == "https://example.test/auth/v1/user"
        assert headers["apikey"] == "public-test"
        return httpx.Response(
            200,
            json={
                "id": "12345678-1234-1234-1234-123456789abc",
                "user_metadata": {"name": "Алекс"},
            },
        )

    def grant(url, headers, json, **kwargs):
        assert url == "https://example.test/rest/v1/docproc_channels"
        assert headers["apikey"] == "sb_secret_test"
        assert json == {
            "project": pid,
            "member": "12345678-1234-1234-1234-123456789abc",
        }
        return httpx.Response(201)

    monkeypatch.setattr(workspace.httpx, "get", user)
    monkeypatch.setattr(workspace.httpx, "post", grant)
    assert "sb_secret" not in client.get("/api/config").text
    client.headers["Authorization"] = "Bearer signed"
    pid, _ = create(client)
    assert result(client.post("/api/projects/" + pid + "/channel"))["enabled"]


def test_snapshot_survives_file_removal(client, monkeypatch):
    from threading import Event

    started, release = Event(), Event()

    def model(*args):
        started.set()
        release.wait(5)
        return "Сборка из файлов DOCX."

    monkeypatch.setattr(ai, "call", model)
    pid, _ = create(client)
    client.headers["X-Project"] = pid
    doc = result(client.post("/api/docs", files={"file": (A.name, A.read_bytes())}))
    body = dict(
        docs=[doc["id"]],
        sheets=[
            dict(
                id="s",
                name="Снимок",
                template=result(
                    client.post("/api/docs", files={"file": (T.name, T.read_bytes())})
                )["id"],
                nodes=[dict(id="n", kind="block", doc=doc["id"])],
                edges=[
                    dict(
                        id="e",
                        source="n",
                        target="output",
                        section=0,
                        rule="custom",
                        instruction="Изложи кратко",
                    )
                ],
            )
        ],
    )
    url = "/api/projects/" + pid
    rev = result(client.put(url, json=body))["rev"]
    job = result(
        client.post(
            "/api/run",
            json={"rev": rev, "sheet": "s", "ai": {"key": "never-persist-this-value"}},
        )
    )
    assert started.wait(3)
    result(client.delete("/api/docs/" + doc["id"]))
    release.set()
    for _ in range(150):
        row = result(client.get("/api/jobs"))[0]
        if row["state"] == "done":
            break
        time.sleep(0.02)
    assert row["state"] == "done"
    doc = Document(BytesIO(client.get("/api/jobs/" + job["id"]).content))
    assert "Сборка из файлов DOCX." in [p.text for p in doc.paragraphs]
    assert b"never-persist-this-value" not in (main.DATA / "app.sqlite").read_bytes()


def test_multi_input_transform_and_filter(client, monkeypatch):
    c = client
    pid, _ = create(c)
    c.headers["X-Project"] = pid

    def upload(p):
        return result(c.post("/api/docs", files={"file": (p.name, p.read_bytes())}))[
            "id"
        ]

    a, b = upload(A), upload(B)
    nodes = [
        dict(id="n", kind="block", doc=a, block=1),
        dict(id="m", kind="block", doc=b, block=1),
        dict(id="mix", kind="transform", rule="custom", instruction="Исправь"),
    ]
    edges = [
        dict(id="1", source="m", target="mix", figures=False),
        dict(id="2", source="n", target="mix"),
        dict(id="3", source="mix", target="output", section=0),
        dict(id="4", source="m", target="output", section=1),
    ]
    rev = result(
        c.put(
            "/api/projects/" + pid,
            json={
                "docs": [a, b],
                "sheets": [
                    dict(
                        id="s",
                        name="Общий",
                        template=upload(T),
                        nodes=nodes,
                        edges=edges,
                    )
                ],
            },
        )
    )["rev"]
    calls = []

    def transform(cfg, rule, text, *args):
        calls.append(text)
        return text

    monkeypatch.setattr(ai, "transform", transform)
    job = result(c.post("/api/run", json={"sheet": "s", "rev": rev}))
    for _ in range(120):
        row = result(c.get("/api/jobs"))[0]
        if row["state"] in ("done", "error"):
            break
        time.sleep(0.025)
    assert row["state"] == "done", row
    assert len(calls) == 1
    assert calls[0].startswith("Убедитесь") and "Для запуска" in calls[0]
    assert "Рисунок 1" not in calls[0] and "Таблица 1" not in calls[0]
    doc = Document(BytesIO(c.get("/api/jobs/" + job["id"]).content))
    assert len(doc.inline_shapes) == len(doc.tables) == 1
    assert row["nodes"]["mix"] == "done" and row["nodes"]["output"] == "done"
    assert row["effects"] == [
        {
            "node": "mix",
            "edge": None,
            "rule": "custom",
            "section": 0,
            "before": len(calls[0]),
            "after": len(calls[0]),
            "status": "unchanged",
        }
    ]


@pytest.mark.parametrize("status,attempts", [(401, 1), (404, 1), (503, 3)])
def test_retry_policy(monkeypatch, status, attempts):
    import httpx

    calls = []

    def send(self, *args, **kw):
        calls.append(kw)
        return httpx.Response(status)

    monkeypatch.setattr(ai.httpx.Client, "post", send)
    monkeypatch.setattr(ai.time, "sleep", lambda n: None)
    with pytest.raises(ValueError):
        ai.call(ai.Settings(), [{"role": "user", "content": "Проверка"}])
    assert len(calls) == attempts


def test_document_inputs_merge_in_list_order_and_validate(tmp_path, monkeypatch):
    from app.graph import Plan, Start, State

    paths = {}
    for name in ("a", "b"):
        d = Document()
        d.add_paragraph("Вне разделов")
        for n in (1, 2):
            d.add_heading(f"Заголовок {name}{n}", 1)
            d.add_paragraph(f"Текст {name}{n}")
        paths[name] = tmp_path / f"{name}.docx"
        d.save(paths[name])
    paths["t"] = T
    state = State.model_validate(
        {
            "docs": ["a", "b"],
            "sheets": [
                {
                    "id": "s",
                    "name": "Сводка",
                    "template": "t",
                    "nodes": [
                        {"id": "a1", "kind": "document", "doc": "a"},
                        {"id": "b1", "kind": "document", "doc": "b"},
                        {"id": "mix", "kind": "transform", "rule": "merge"},
                    ],
                    "edges": [
                        {"id": "1", "source": "b1", "target": "mix"},
                        {"id": "2", "source": "a1", "target": "mix"},
                        {"id": "3", "source": "mix", "target": "output", "section": 0},
                    ],
                }
            ],
        }
    )
    files = {i: {"name": p.name, "blocks": 2} for i, p in paths.items()}
    state.check(files)
    calls = []

    def mock(cfg, rule, text, *args):
        calls.append((rule.rule, text))
        return "Сводка готова"

    monkeypatch.setattr(ai, "transform", mock)
    start = Start(sheet="s", rev=0)
    plan = Plan(state, start, files)
    output = tmp_path / "out.docx"
    assert plan.refs == {"a", "b", "t"}
    assert not plan.run(paths.__getitem__, output, lambda *args: None)
    assert calls == [("merge", "Текст b1\n\nТекст b2\n\nТекст a1\n\nТекст a2")]
    assert [p.text for p in Document(output).paragraphs][2] == "Сводка готова"
    files["a"]["blocks"] = 0
    with pytest.raises(ValueError, match="не содержит блоков"):
        state.check(files)
    files["a"]["blocks"] = 2
    sheet = state.sheets[0]
    sheet.nodes[0].doc = "other"
    with pytest.raises(ValueError, match="недоступен"):
        state.check(files)
    sheet.nodes[0].doc = "a"
    sheet.template, sheet.mode = "t", "template"
    sheet.edges[-1].section = 0
    sheet.nodes[1].kind, sheet.nodes[1].doc, sheet.nodes[1].block = "block", "a", 1
    with pytest.raises(ValueError, match="Повторная связь"):
        Plan(state, start, files)
    state.forget("a")
    assert [n.id for n in sheet.nodes] == ["mix"]
    assert [e.id for e in sheet.edges] == ["3"]


def test_server_only_ai_and_isolated_teams(client, monkeypatch):
    from app.users import provision

    monkeypatch.setenv("SERVER", "1")
    monkeypatch.setenv("AI_URL", "http://127.0.0.1:11434/v1")
    monkeypatch.setenv("AI_HOSTS", "127.0.0.1")
    monkeypatch.setenv("AI_MODEL", "учебная-модель")
    monkeypatch.setenv("AI_KEY", "server-only-test-value")
    monkeypatch.delenv("SUPABASE_URL", raising=False)
    provision(main.DATA, 2)
    path = main.DATA / "Участники_01-02.tsv"
    rows = path.read_text(encoding="utf-8-sig").splitlines()[1:]
    assert len(rows) == 2 and len({row.split("\t")[2] for row in rows}) == 2
    assert client.get("/" + path.name).status_code == 404
    assert client.post("/api/test", json={}).status_code == 401
    credentials = []
    for row in rows:
        _, email, key = row.split("\t")
        token = result(
            client.post("/api/login", json={"email": email, "password": key})
        )["token"]
        credentials.append({"Authorization": "Bearer " + token})
    first, second = credentials
    home = result(client.get("/api/home", headers=first))
    private = next(t["id"] for t in home["teams"] if t["personal"])
    pid = result(
        client.post(
            "/api/projects", json=dict(team=private, name="Личное"), headers=first
        )
    )["id"]
    assert client.get("/api/projects/" + pid, headers=second).status_code == 403
    common = home["projects"][0]["id"]
    assert client.get("/api/projects/" + common, headers=second).status_code == 200
    first["X-Project"] = common
    second["X-Project"] = common
    config = result(client.get("/api/config"))
    assert config["url"] == "" and config["model"] == "учебная-модель"
    assert config["ai_host"] == "127.0.0.1"
    assert "server-only-test-value" not in str(config)
    custom = {
        "url": "https://example.test/other",
        "model": "ignored",
        "key": "from-browser",
    }
    calls = []

    def fake(cfg, messages):
        calls.append((cfg.url, cfg.model, cfg.key.get_secret_value()))
        return "Проверено"

    monkeypatch.setattr(ai, "call", fake)
    assert client.post("/api/models", json=custom, headers=first).status_code == 403
    assert (
        result(client.post("/api/test", json=custom, headers=first))["answer"]
        == "Проверено"
    )
    doc = result(
        client.post(
            "/api/docs", files={"file": (A.name, A.read_bytes())}, headers=first
        )
    )
    assert (
        result(client.get("/api/docs/" + doc["id"], headers=second))["blocks"]
        == doc["blocks"]
    )
    sheet = dict(
        id="graph",
        template=result(
            client.post(
                "/api/docs", files={"file": (T.name, T.read_bytes())}, headers=first
            )
        )["id"],
        name="Проверка",
        nodes=[dict(id="a", kind="block", doc=doc["id"], block=1)],
        edges=[dict(id="edge", source="a", target="output", section=0, rule="short")],
    )
    rev = result(
        client.put(
            "/api/projects/" + common,
            json=dict(docs=[doc["id"]], sheets=[sheet]),
            headers=first,
        )
    )
    task = result(
        client.post(
            "/api/run", json=dict(**rev, sheet="graph", ai=custom), headers=second
        )
    )
    for _ in range(120):
        job = result(client.get("/api/jobs", headers=first))[0]
        if job["state"] in ("done", "error"):
            break
        time.sleep(0.025)
    assert job["state"] == "done"
    assert len(calls) > 1 and all(
        call
        == ("http://127.0.0.1:11434/v1", "учебная-модель", "server-only-test-value")
        for call in calls
    )
    assert client.get("/api/jobs/" + task["id"], headers=first).status_code == 200
    assert b"server-only-test-value" not in (main.DATA / "app.sqlite").read_bytes()
    assert b"from-browser" not in (main.DATA / "app.sqlite").read_bytes()

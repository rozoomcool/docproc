"""Run inside the application container, with no external network or host volumes."""

import os
import subprocess
import sys
import time
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory

import httpx
from docx import Document


ROOT = Path(__file__).resolve().parents[1]


def smoke(data):
    with httpx.Client(base_url="http://127.0.0.1:18739/api/", trust_env=False) as c:
        for i in range(90):
            try:
                assert c.get("config").json()["server"]
                break
            except httpx.ConnectError:
                time.sleep(0.1)
        _, email, key = (
            (Path(data) / "Участники_01-01.tsv")
            .read_text(encoding="utf-8-sig")
            .splitlines()[1]
            .split("\t")
        )
        credentials = {"email": email, "password": key}
        token = c.post("login", json=credentials).raise_for_status().json()["token"]
        c.headers["Authorization"] = "Bearer " + token
        team = c.get("home").raise_for_status().json()["teams"][0]["id"]
        pid = (
            c.post("projects", json={"team": team, "name": "Linux"})
            .raise_for_status()
            .json()["id"]
        )
        c.headers["X-Project"] = pid
        src = ROOT / "frontend/static/samples/Регламент.docx"
        source = (
            c.post("docs", files={"file": (src.name, src.read_bytes())})
            .raise_for_status()
            .json()
        )
        template = src.parent / "Руководство.docx"
        target = (
            c.post("docs", files={"file": (template.name, template.read_bytes())})
            .raise_for_status()
            .json()
        )
        graph = {
            "mode": "template",
            "template": target["id"],
            "id": "s",
            "name": "Регламент",
            "nodes": [{"id": "a", "kind": "block", "doc": source["id"], "block": 1}],
            "edges": [{"id": "link", "source": "a", "target": "output", "section": 0}],
        }
        revision = (
            c.put("projects/" + pid, json={"docs": [source["id"]], "sheets": [graph]})
            .raise_for_status()
            .json()
        )
        job = c.post("run", json={**revision, "sheet": "s"}).raise_for_status().json()
        for i in range(100):
            row = c.get("jobs").raise_for_status().json()[0]
            if row["state"] in ("done", "error"):
                break
            time.sleep(0.05)
        assert row["state"] == "done", row
        doc = Document(BytesIO(c.get("jobs/" + job["id"]).raise_for_status().content))
        assert len(doc.inline_shapes) == 1 and any(
            "Убедитесь" in p.text for p in doc.paragraphs
        )
        print(
            "HTTP login, project, source, graph, job, download and image OK",
            sys.platform,
        )


if __name__ == "__main__":
    with TemporaryDirectory() as data:
        server = subprocess.Popen(
            [
                sys.executable,
                str(ROOT / "run.py"),
                "--server",
                "--no-browser",
                "--host",
                "127.0.0.1",
                "--port",
                "18739",
            ],
            env={**os.environ, "DATA_DIR": data, "TEST_USERS": "1", "SUPABASE_URL": ""},
        )
        try:
            smoke(data)
        finally:
            server.terminate()
            server.wait(timeout=10)

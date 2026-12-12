import time

import pytest
from docx import Document
from docx.enum.style import WD_STYLE_TYPE
from docx.oxml import OxmlElement
from docx.shared import Pt
from fastapi.testclient import TestClient

from app import ai, build, main
from app.word import Source, w

BASE = main.STATIC / "samples"
A, B, T = [
    BASE / (s + ".docx") for s in ["Техническое задание", "Регламент", "Руководство"]
]
a, b, t = "a" * 32, "b" * 32, "c" * 32
paths = {a: A, b: B, t: T}


def run(tmp_path, flows, template=T):
    out = tmp_path / "result.docx"
    req = ai.Request(docs=[a, b], template=t, flows=flows)
    build.run(req, {**paths, t: template}.__getitem__, out, lambda *args: None)
    return Source(out)


def test_headings(tmp_path):
    d = Document()
    d.add_heading("Титул", 0)
    d.add_paragraph("Содержание")
    d.add_heading("Главный", 1)
    d.add_paragraph("A")
    s = d.styles.add_style("Особый", WD_STYLE_TYPE.PARAGRAPH)
    s.base_style = d.styles["Heading 2"]
    d.add_paragraph("Подраздел", s)
    p = d.add_paragraph("Прямое оформление")
    level = OxmlElement("w:outlineLvl")
    level.set(w("val"), "0")
    p._p.get_or_add_pPr().append(level)
    d.add_heading("Согласовано", 2)
    d.add_table(1, 1).cell(0, 0).text = "Скрыто"
    d.add_paragraph("Текст с фразой Согласовано внутри")
    d.add_heading("Пустой", 1)
    d.save(tmp_path / "h.docx")
    blocks = Source(tmp_path / "h.docx").blocks
    assert [b.title for b in blocks] == ["Главный", "Подраздел", "Пустой"]
    assert blocks[0].meta()["text"] == "A"
    assert (
        blocks[1].meta()["text"]
        == "Прямое оформление\nТекст с фразой Согласовано внутри"
    )
    assert blocks[2].meta()["empty"]


def test_direct_no_network_and_order(tmp_path, monkeypatch):
    monkeypatch.setattr(ai, "call", lambda *a: pytest.fail("direct called AI"))
    d = Document(T)
    d.paragraphs[1].insert_paragraph_before("Титульный текст")
    d.paragraphs[3].insert_paragraph_before("Имевшийся абзац")
    tmp = tmp_path / "template.docx"
    d.save(tmp)
    before = tmp.read_bytes()
    result = run(
        tmp_path,
        [dict(target=0, inputs=[dict(doc=b, block=1), dict(doc=a, block=1)])],
        tmp,
    )
    assert tmp.read_bytes() == before
    assert len(result.blocks) == 4
    first = result.blocks[0]
    assert [k for k, _ in first.parts] == [
        "text",
        "text",
        "table",
        "text",
        "figure",
        "text",
    ]
    assert first.parts[0][1] == "Имевшийся абзац"
    assert len(result.doc.inline_shapes) == 1 and len(result.doc.tables) == 1
    assert result.doc.sections[0].footer.paragraphs[0].text == "Учебный пример · Связка"
    par = next(p for p in result.doc.paragraphs if "Windows" in p.text)
    assert par.runs[0].font.size == Pt(14)
    assert par.runs[0].font.name == "Times New Roman"
    assert par.paragraph_format.line_spacing == Pt(18)
    assert round(par.paragraph_format.first_line_indent.cm, 2) == 1.25


def test_filter_and_unique_ids(tmp_path):
    result = run(
        tmp_path,
        [
            dict(
                target=i,
                inputs=[
                    dict(doc=b, block=1, figures=i != 0),
                    dict(doc=a, block=1, tables=False),
                ],
            )
            for i in range(3)
        ],
    )
    assert len(result.doc.tables) == 0
    assert "Таблица 1" not in result.blocks[0].meta()["text"]
    assert not result.blocks[0].meta()["figures"]
    assert "Рисунок 1 –" not in result.blocks[0].meta()["text"]
    ids = [n.get("id") for n in result.doc.element.iter() if n.tag.endswith("}docPr")]
    assert len(ids) == len(set(ids)) == 2


@pytest.mark.parametrize(
    "rule,figures,count",
    [("short", True, 2), ("long", False, 1), ("custom", True, 2), ("merge", True, 1)],
)
def test_model_rules(rule, figures, count, tmp_path, monkeypatch):
    sent = []

    def mock(cfg, msg):
        sent.append(msg[1]["content"])
        return msg[1]["content"]

    monkeypatch.setattr(ai, "call", mock)
    result = run(
        tmp_path,
        [
            dict(
                target=0,
                inputs=[dict(doc=b, block=1, figures=figures)],
                rule=rule,
                instruction="Сохрани текст",
            )
        ],
    )
    assert len(sent) == count * (
        4 if rule in ("short", "long") else 1
    ) and result.blocks[0].meta()["figures"] == int(figures)
    assert "Рисунок 1 –" not in "".join(sent)


def test_bad_markers(tmp_path, monkeypatch):
    monkeypatch.setattr(ai, "call", lambda *args: "Нет меток")
    with pytest.raises(ValueError, match="меток"):
        run(tmp_path, [dict(target=0, inputs=[dict(doc=a, block=1)], rule="merge")])


def test_model_clean():
    assert ai.clean("<think>мысли</think>\n# **Пункт**\n* Данные") == "Пункт\n– Данные"
    assert list(build.chunks("а" * 5900 + "\n\n" + "б" * 200)) == [
        "а" * 5900,
        "б" * 200,
    ]


def test_jobs_and_workspace(tmp_path, monkeypatch):
    monkeypatch.setattr(main, "DATA", tmp_path)
    with TestClient(main.app, headers={"X-Workspace": "a" * 64}) as c:

        def send(path):
            return c.post(
                "/api/docs", files={"file": (path.name, path.read_bytes())}
            ).json()["id"]

        assert (
            c.post("/api/docs", files={"file": ("bad.docx", b"not a zip")}).status_code
            == 400
        )
        assert (
            c.post("/api/docs", files={"file": ("test.doc", b"bad")}).status_code == 400
        )
        src, template = send(A), send(T)
        data = {
            "docs": [src],
            "template": template,
            "flows": [dict(target=0, inputs=[dict(doc=src, block=1)])],
        }
        jid = c.post("/api/jobs", json=data).json()["id"]
        for _ in range(100):
            row = c.get("/api/jobs").json()[0]
            if row["state"] == "done":
                break
            time.sleep(0.05)
        assert row["state"] == "done"
        assert c.get("/api/jobs/" + jid).content[:2] == b"PK"
        assert (
            c.get("/api/jobs/" + jid, headers={"X-Workspace": "b" * 64}).status_code
            == 404
        )
        assert c.get("/api/jobs", headers={"X-Workspace": "b" * 64}).json() == []
        assert c.delete("/api/jobs/" + jid).is_success
        assert c.get("/api/jobs").json() == []
        data["flows"] *= 2
        assert c.post("/api/jobs", json=data).status_code == 400
        assert c.delete("/api/docs/" + src).is_success
        assert c.get("/api/docs").json() == [template]


@pytest.mark.parametrize("second_target", [1, 2])
def test_per_block_instructions_and_destinations(tmp_path, monkeypatch, second_target):
    calls = []

    def transform(cfg, messages):
        instruction = messages[0]["content"].splitlines()[-1]
        calls.append((instruction, messages[1]["content"]))
        return {
            "Правило А": "Результат А " + messages[1]["content"],
            "Правило Б": messages[1]["content"] + " Результат Б",
        }[instruction]

    monkeypatch.setattr(ai, "call", transform)
    result = run(
        tmp_path,
        [
            dict(
                target=second_target,
                inputs=[dict(doc=b, block=0)],
                rule="custom",
                instruction="Правило Б",
            ),
            dict(
                target=1,
                inputs=[dict(doc=a, block=1)],
                rule="custom",
                instruction="Правило А",
            ),
            dict(target=0, inputs=[dict(doc=a, block=0)], rule="direct"),
        ],
    )
    assert len(calls) == 2
    assert calls[0][0] == "Правило А" and "Для запуска" in calls[0][1]
    assert calls[1][0] == "Правило Б" and "Перед первым запуском" in calls[1][1]
    assert result.blocks[1].meta()["tables"] == 1
    assert "Приложение предназначено" in result.blocks[0].meta()["text"]
    assert result.blocks[1].meta()["text"].startswith("Результат А")
    assert result.blocks[second_target].meta()["text"].endswith("Результат Б")
    if second_target != 1:
        assert "Результат Б" not in result.blocks[1].meta()["text"]

"""Regression cases for the December DOCX acceptance audit."""

import json
from pathlib import Path
from unittest.mock import patch

import httpx
import pytest
from app import ai, build
from app.graph import Plan, Rule, Sheet, Start, State
from app.word import Source, w
from docx import Document
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml import OxmlElement
from docx.shared import Cm, Pt
from pydantic import ValidationError

ROOT = Path(__file__).resolve().parents[2]
KIT = ROOT / "test materials"
TEMPLATE = KIT / "02_Шаблоны" / "08_Итоговый_документ_4.docx"


def test_real_template_filling_and_format(tmp_path):
    sheet = json.loads((KIT / "04_Схемы" / "A_Таблицы_и_рисунки.json").read_text())
    src = KIT / "01_Исходники" / sheet["sources"][0]
    dest = tmp_path / "result.docx"
    assert sheet["template"] == TEMPLATE.name
    assert [b.level for b in Source(TEMPLATE).blocks] == [1] * 4
    assert all(not b.parts for b in Source(TEMPLATE).blocks)
    path = {"s": src, "t": TEMPLATE}
    nodes = [{**n, "doc": "s", "block": n["index"]} for n in sheet["nodes"]]
    edges = [{**e, "section": e["section"]["index"]} for e in sheet["edges"]]
    state = State(
        docs=["s"],
        sheets=[dict(id="new", template="t", name="Итог", nodes=nodes, edges=edges)],
    )
    plan = Plan(state, Start(rev=0, sheet="new"))
    with patch.object(ai, "call", side_effect=AssertionError("direct must not use AI")):
        assert plan.run(path.__getitem__, dest, lambda *a: None) == []
    out = Source(dest)
    assert [(b.title, b.number) for b in out.blocks] == [
        (b.title, b.number) for b in Source(TEMPLATE).blocks
    ]
    assert [b.meta()["tables"] for b in out.blocks] == [1, 1, 0, 0]
    assert [b.meta()["figures"] for b in out.blocks] == [1, 0, 1, 0]
    for b, mark in zip(out.blocks, ("Ф001", "Ф002", "Ф003", "Ф100"), strict=True):
        assert mark in b.meta()["text"]
    assert (
        out.doc.sections[0].header.paragraphs[0].text
        == Document(TEMPLATE).sections[0].header.paragraphs[0].text
    )
    for p in out.doc.paragraphs[1:]:
        if not p.text or p.style and p.style.name.startswith("Heading"):
            continue
        f = p.paragraph_format
        assert p.alignment == WD_ALIGN_PARAGRAPH.JUSTIFY
        assert f.line_spacing == Pt(18)
        assert f.left_indent == f.right_indent == f.space_after == f.space_before == 0
        assert abs(f.first_line_indent - Cm(1.25)) < 1000
        for r in p.runs:
            if r.text:
                assert r.font.size == Pt(14) and r.font.name == "Times New Roman"
        assert "—" not in p.text


def test_sdt_roman_and_lists(tmp_path):
    d = Document()
    nid = d.styles["List Number"].element.pPr.numPr.numId.val
    root = d.part.numbering_part.element
    num = next(e for e in root.findall(w("num")) if e.get(w("numId")) == str(nid))
    abstract = num.find(w("abstractNumId")).get(w("val"))
    fmt = next(
        e
        for e in root.findall(w("abstractNum"))
        if e.get(w("abstractNumId")) == abstract
    )
    fmt.find(".//" + w("numFmt")).set(w("val"), "upperRoman")
    for title in ["Первый", "Второй"]:
        p = d.add_heading(title, 1)._p
        p.get_or_add_pPr().get_or_add_numPr().get_or_add_numId().val = nid
        if title == "Второй":
            control = OxmlElement("w:sdt")
            inner = OxmlElement("w:sdtContent")
            p.addnext(control)
            control.append(inner)
            inner.append(p)
        d.add_paragraph("• Проверка")
    d.save(tmp_path / "s.docx")
    blocks = Source(tmp_path / "s.docx").blocks
    assert [(b.number, b.meta()["text"]) for b in blocks] == [
        ("I", "– Проверка"),
        ("II", "– Проверка"),
    ]


def test_document_without_template_rejected():
    with pytest.raises(ValidationError):
        Sheet(id="s", name="x", mode="new")
    state = State(
        docs=["s"],
        sheets=[
            {"id": "s", "name": "x", "nodes": [dict(kind="block", doc="s", id="b")]}
        ],
    )
    with pytest.raises(ValueError, match="итоговый"):
        state.check({"s": {"blocks": 1}})
    with pytest.raises(ValueError, match="итоговый"):
        Plan(state, Start(sheet="s", rev=0))


@pytest.mark.parametrize("include", [True, False])
def test_fragment_denominator_is_stable(tmp_path, include):
    src = Document()
    src.add_heading("Документ", 1)
    src.add_paragraph("Начало")
    src.add_table(1, 1)
    src.add_paragraph("Конец")
    src.save(tmp_path / "a.docx")
    paths = {"t": TEMPLATE, "a": tmp_path / "a.docx"}
    state = State(
        docs=["a"],
        sheets=[
            dict(
                id="s",
                name="Схема",
                template="t",
                nodes=[
                    dict(id="a", kind="block", doc="a"),
                    dict(
                        id="t", kind="transform", rule="custom", instruction="Проверить"
                    ),
                ],
                edges=[
                    dict(id="i", source="a", target="t"),
                    dict(
                        id="o", source="t", target="output", section=0, tables=include
                    ),
                ],
            )
        ],
    )
    steps = []
    plan = Plan(state, Start(sheet="s", rev=0))
    with patch.object(
        ai, "transform", side_effect=lambda cfg, flow, text, *args: text
    ) as invoke:
        plan.run(
            paths.__getitem__,
            tmp_path / "out.docx",
            lambda done, total, *_: steps.append((done, total)),
        )
    count = 2 if include else 1
    assert invoke.call_count == count
    if not include:
        assert invoke.call_args.args[2] == "Начало\n\nКонец"
    assert {total for _, total in steps} == {count}
    assert steps[-1] == (count, count)


def test_cleanup_and_chunks():
    assert (
        ai.clean("<think>секрет</think>\n# *Тема*\n1. _Пример_\n– ~~Цель~~")
        == "Тема\n– Пример\n– Цель"
    )
    assert ai.clean("текст <think>скрыто") == "текст"
    assert [len(x) for x in build.chunks("а" * 3000 + "\n\n" + "б" * 3000)] == [
        3000,
        3000,
    ]
    assert [len(x) for x in build.chunks("а" * 7000)] == [6000, 1000]
    assert Rule(rule="short", instruction="старая", ytext="old").instruction == ""
    assert ai.changes("Проверить «Мир» 12.02.2026", "Проверить «Труд» 11.02.2026")


@pytest.mark.parametrize("status", [400, 422])
def test_reasoning_not_supported(status, monkeypatch):
    cfg = ai.Settings(url="http://127.0.0.1:11434/v1", model="test", no_thinking=False)
    requests = []

    def handler(req):
        data = json.loads(req.content)
        requests.append(data)
        if "reasoning_effort" in data:
            return httpx.Response(
                status, json={"error": "model does not support thinking"}
            )
        return httpx.Response(
            200, json={"choices": [{"message": {"content": "Готово"}}]}
        )

    client = httpx.Client
    monkeypatch.setattr(
        ai.httpx,
        "Client",
        lambda **kw: client(transport=httpx.MockTransport(handler), **kw),
    )
    for _ in range(2):
        assert ai.call(cfg, [{"role": "user", "content": "тест"}]) == "Готово"
    assert [r.get("reasoning_effort") for r in requests] == ["medium", None, None]
    assert cfg._unsupported and "не поддерживает" in cfg._notice


def test_separate_providers(monkeypatch):
    monkeypatch.setenv("SERVER", "1")
    monkeypatch.setenv("AI_KEY", "server-secret")
    monkeypatch.setenv("AI_URL", "http://127.0.0.1:11434/v1")
    monkeypatch.setenv("AI_HOSTS", "127.0.0.1,api.openai.com")
    cfg = ai.Settings(
        provider="personal",
        url="https://api.openai.com/v1",
        model="chosen",
        key="user-key",
    )
    assert ai.endpoint(ai.job_settings(cfg)) == cfg.url
    assert ai.job_settings(cfg).key.get_secret_value() == "user-key"
    cfg.provider = "server"
    assert ai.job_settings(cfg).key.get_secret_value() == "server-secret"
    assert ai.endpoint(ai.job_settings(cfg)) == "http://127.0.0.1:11434/v1"
    cfg.provider = "personal"
    cfg.url = "http://127.0.0.1:1234/v1"
    with pytest.raises(ValueError):
        ai.endpoint(cfg)


def test_ai_preserves_list_items_and_reports_fallback():
    warnings = []
    original = "– Первый\n\n– Второй"
    rule = Rule(rule="custom", instruction="Изменить время")
    with patch.object(ai, "call", return_value="Первый и второй"):
        assert ai.transform(ai.Settings(), rule, original, warnings, "Блок") == original
    assert "количество пунктов" in warnings[0]


def test_ai_guards_names_codes_and_new_conditions():
    assert ai.changes("Передать Анне", "Передать Борису")
    assert ai.changes("Филиал Ф021", "Филиал Ю021")
    assert ai.changes("Отчёт ООО «Мир»", "Отчёт АО «Мир»")
    assert not ai.changes("Инженера Анну Климову", "Инженер Анна Климова")
    assert ai.added_conditions("Оператор выбирает файл", "Оператор должен выбрать файл")
    assert ai.added_conditions("Список записей", "Список записей с предыдущего дня")


@pytest.mark.parametrize("retries", [0, 2])
def test_expansion_keeps_source_sentence_if_model_adds_a_condition(retries):
    warnings = []
    original = "Оператор открыл журнал. Проверил заявки."
    with patch.object(
        ai,
        "call",
        side_effect=[original] * retries
        + ["Оператор открыл бумажный журнал. Осуществил проверку поступивших заявок."],
    ):
        result = ai.transform(
            ai.Settings(), Rule(rule="long"), original, warnings, "Блок"
        )
    assert result == "Оператор открыл журнал. Осуществил проверку поступивших заявок."
    assert not warnings

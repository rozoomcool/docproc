"""Saved editor state, validation and execution of one immutable graph revision."""

from collections import defaultdict
from graphlib import CycleError, TopologicalSorter
from io import BytesIO
from typing import Annotated, Literal

from docx import Document
from pydantic import BaseModel, Field, FiniteFloat

from . import ai
from .ai import Settings
from .build import chunks
from .word import Block, Source, Writer

Id = Annotated[str, Field(pattern=r"^[a-zA-Z0-9_-]{1,90}$")]
Name = Annotated[str, Field(min_length=1, max_length=150)]


class Rule(BaseModel):
    rule: Literal["direct", "short", "long", "custom", "merge"] = "direct"
    instruction: str = Field(default="", max_length=4000)
    ytext: str = ""


class Node(Rule):
    id: Id
    kind: Literal["block", "document", "transform"]
    doc: Id | None = None
    block: int = Field(default=0, ge=0)
    tables: bool = True
    figures: bool = True
    x: FiniteFloat = 40
    y: FiniteFloat = 80


class Edge(Rule):
    id: Id
    source: Id
    target: Id
    section: int | None = Field(default=None, ge=0)
    tables: bool | None = None
    figures: bool | None = None


class Sheet(BaseModel):
    id: Id
    name: Name
    nodes: list[Node] = []
    edges: list[Edge] = []
    template: Id | None = None
    mode: Literal["new", "template"] = "new"
    x: FiniteFloat = 740
    y: FiniteFloat = 90

    def topology(self):
        nodes = {n.id: n for n in self.nodes}
        if (
            len(nodes) != len(self.nodes)
            or "output" in nodes
            or len({e.id for e in self.edges}) != len(self.edges)
        ):
            raise ValueError("Повторяющиеся идентификаторы графа")
        parents = defaultdict(list)
        pairs = set()
        for e in self.edges:
            if e.source not in nodes or (
                e.target != "output"
                and (e.target not in nodes or nodes[e.target].kind != "transform")
            ):
                raise ValueError("Проверьте входы и выходы связи")
            key = (e.source, e.target, e.section if e.target == "output" else None)
            if key in pairs:
                raise ValueError("Такая связь уже есть")
            pairs.add(key)
            parents[e.target].append(e)
        try:
            order = list(
                TopologicalSorter(
                    {i: [e.source for e in parents[i]] for i in nodes}
                ).static_order()
            )
        except CycleError:
            raise ValueError("Схема содержит цикл") from None
        return nodes, parents, order


class State(BaseModel):
    rev: int = 0
    docs: list[Id] = []
    sheets: list[Sheet] = []

    def check(self, files):
        if len(set(self.docs)) != len(self.docs) or len(
            {s.id for s in self.sheets}
        ) != len(self.sheets):
            raise ValueError("Повторяющийся документ или схема")
        if not set(self.docs) <= files.keys():
            raise ValueError("Исходный файл недоступен")
        for s in self.sheets:
            s.topology()
            if s.template and (s.template not in files or s.template in self.docs):
                raise ValueError("Итоговый DOCX недоступен")
            for n in s.nodes:
                if n.kind in ("block", "document"):
                    if n.doc not in self.docs or not files[n.doc]["blocks"]:
                        raise ValueError(
                            "Исходный документ недоступен или не содержит блоков"
                        )
                    if n.kind == "block" and n.block >= files[n.doc]["blocks"]:
                        raise ValueError("Исходный блок недоступен")
            for e in s.edges:
                if (
                    e.section is not None
                    and s.mode == "template"
                    and (not s.template or e.section >= files[s.template]["blocks"])
                ):
                    raise ValueError("Раздел назначения не найден")

    def forget(self, uid):
        self.docs = [d for d in self.docs if d != uid]
        for s in self.sheets:
            lost = {n.id for n in s.nodes if n.doc == uid}
            s.nodes = [n for n in s.nodes if n.id not in lost]
            s.edges = [
                e for e in s.edges if e.source not in lost and e.target not in lost
            ]
            if s.template == uid:
                s.template = None
                for e in s.edges:
                    e.section = None


class Start(BaseModel):
    rev: int
    sheet: Id
    ai: Settings = Field(default_factory=Settings)


def join_text(parts):
    """Keep each object with its own DOCX and merge adjacent paragraphs in linear time."""
    paragraphs = []
    for kind, value, src in parts:
        if kind == "text":
            paragraphs.append(value)
            continue
        if paragraphs:
            yield "text", "\n\n".join(paragraphs), None
            paragraphs.clear()
        yield kind, value, src
    if paragraphs:
        yield "text", "\n\n".join(paragraphs), None


class Plan:
    def __init__(self, state, request, files=None):
        self.ai = request.ai
        self.names = {
            d: (files or {}).get(d, {}).get("name") or f"Документ №{i}"
            for i, d in enumerate(state.docs, 1)
        }
        s = next((x for x in state.sheets if x.id == request.sheet), None)
        if not s or not state.docs:
            raise ValueError("Выберите схему и добавьте исходные документы")
        self.template = s.template if s.mode == "template" else None
        if s.mode == "template" and not self.template:
            raise ValueError("Загрузите итоговый DOCX")
        self.nodes, self.parents, order = s.topology()
        self.routes = []
        self.refs = set([self.template] if self.template else [])
        ranks = {d: i for i, d in enumerate(state.docs)}
        seen = set()
        assigned = defaultdict(set)
        for out in self.parents["output"]:
            if self.template and out.section is None:
                raise ValueError("Назначьте раздел каждому входу итогового документа")
            needed = {out.source}
            for nid in reversed(order):
                if nid in needed:
                    needed.update(e.source for e in self.parents[nid])
            stages = [self.nodes[nid] for nid in order if nid in needed]
            seen.update(needed)
            positions = []
            self.validate(out)
            for n in stages:
                if n.kind in ("block", "document"):
                    self.refs.add(n.doc)
                    block = n.block if n.kind == "block" else None
                    positions.append((ranks[n.doc], block or 0))
                    if self.template:
                        used = assigned[n.doc, out.section]
                        if None in used or block in used or (block is None and used):
                            raise ValueError("Повторная связь с тем же разделом")
                        used.add(block)
                else:
                    if not self.parents[n.id]:
                        raise ValueError("У преобразования нет входов")
                    self.validate(n)
                    for e in self.parents[n.id]:
                        self.validate(e)
            self.routes.append((out, stages, min(positions)))
        if not self.routes:
            raise ValueError("Добавьте хотя бы один блок в итоговый документ")
        if self.template:
            self.routes.sort(key=lambda t: (t[0].section, t[2]))
        self.unused = len(self.nodes) - len(seen)
        self.statuses = {key: "queued" for key in seen | {"output"}}

    def validate(self, rule):
        if rule.rule != "direct":
            ai.endpoint(self.ai)
            if not self.ai.model.strip():
                raise ValueError("Укажите модель ИИ")
        if rule.rule == "custom" and not rule.instruction.strip():
            raise ValueError("Введите инструкцию преобразования")

    def run(self, path, output, progress):
        if self.template:
            target = Source(path(self.template))
        else:
            buf = BytesIO()
            Document().save(buf)
            buf.seek(0)
            target = Source(buf)
            anchor = target.doc.add_paragraph()._p
            target.blocks.append(Block("Итоговый документ", "", 0, anchor))
        writer = Writer(target)
        sources = {i: Source(path(i)) for i in self.refs if i != self.template}
        warnings = []
        if self.unused:
            warnings.append(
                f"Пропущено узлов без связи с итоговым документом — {self.unused}."
            )
        done = 0
        total = sum(
            1 + sum(n.kind == "transform" for n in route) for _, route, _ in self.routes
        )
        for pos, (out, route, _) in enumerate(self.routes, 1):
            dest = out.section if self.template else 0
            heading = (
                target.blocks[dest].title
                if self.template
                else f"Итоговый документ · позиция {pos}"
            )
            results = {}
            names = {}

            def apply(rule, parts, title, reserved=True, heading=heading):
                nonlocal done, total
                label = ai.RULES[rule.rule] + " · " + title + " → " + heading
                node_id = rule.id if isinstance(rule, Node) else rule.source
                if rule.rule == "direct":
                    progress(done, total, label, node_id)
                    done += 1
                    return parts
                split = [
                    (k, chunk, src)
                    for k, v, src in parts
                    for chunk in (chunks(v) if k == "text" else [v])
                ]
                count = sum(k == "text" for k, _, _ in split)
                total += max(1, count) - int(reserved)
                progress(done, total, label, node_id)
                result = []
                for k, v, src in split:
                    if k == "text":
                        v = ai.transform(self.ai, rule, v, warnings, label)
                        done += 1
                        progress(done, total, label, node_id)
                    result.append((k, v, src))
                if not count:
                    done += 1
                return result

            def read(edge, results=results):
                n = self.nodes[edge.source]
                tables = n.tables if edge.tables is None else edge.tables
                figures = n.figures if edge.figures is None else edge.figures
                if n.kind in ("block", "document"):
                    src = sources[n.doc]
                    blocks = (
                        src.blocks if n.kind == "document" else [src.blocks[n.block]]
                    )
                    items = list(
                        join_text(
                            (k, v, src)
                            for block in blocks
                            for k, v in block.fragments(tables, figures)
                        )
                    )
                else:
                    items = [
                        part
                        for part in results[n.id]
                        if part[0] == "text"
                        or (tables if part[0] == "table" else figures)
                    ]
                return items

            for n in route:
                if n.kind == "document":
                    names[n.id] = self.names[n.doc]
                    self.statuses[n.id] = "done"
                    if not any(b.parts for b in sources[n.doc].blocks):
                        warnings.append("Нет содержимого: " + names[n.id])
                    continue
                if n.kind == "block":
                    b = sources[n.doc].blocks[n.block]
                    names[n.id] = b.title
                    self.statuses[n.id] = "done"
                    if not b.parts:
                        warnings.append("Нет содержимого: " + b.title)
                    continue
                names[n.id] = " + ".join(
                    dict.fromkeys(names[e.source] for e in self.parents[n.id])
                )[:250]
                joined = []
                for e in self.parents[n.id]:
                    parts = read(e)
                    if e.rule != "direct":
                        parts = apply(e, parts, names[e.source], False)
                    joined.extend(parts)
                results[n.id] = apply(n, list(join_text(joined)), names[n.id])
            parts = apply(out, read(out), names[out.source])
            if parts:
                writer.insert(dest, parts)
            else:
                warnings.append("Пустой вход: " + names[out.source])
        if not self.template:
            anchor.getparent().remove(anchor)
        progress(done, total, "Сохранение DOCX", "output")
        target.doc.save(output)
        return list(dict.fromkeys(warnings))

"""Saved editor state, validation and execution of one immutable graph revision."""

import json
from collections import defaultdict
from graphlib import CycleError, TopologicalSorter
from typing import Annotated, Literal

from pydantic import BaseModel, Field, FiniteFloat, model_validator

from . import ai
from .ai import Settings
from .build import chunks
from .word import Source, Writer

Id = Annotated[str, Field(pattern=r"^[a-zA-Z0-9_-]{1,90}$")]
Name = Annotated[str, Field(min_length=1, max_length=150)]


class Rule(BaseModel):
    rule: Literal["direct", "short", "long", "custom", "merge"] = "direct"
    instruction: str = Field(default="", max_length=4000)
    ytext: str = ""

    @model_validator(mode="after")
    def active_rule(self):
        if self.rule != "custom":
            self.instruction = self.ytext = ""
        return self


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
    mode: Literal["template"] = "template"
    # Opt into manual ordering only on explicit user action.
    manual_order: bool = False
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
            # A source can have several destinations that disappeared when
            # replacing the DOCX. Keep their distinct rules until reassigned.
            unresolved = (
                self.mode == "template" and e.target == "output" and e.section is None
            )
            if key in pairs and not unresolved:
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
        # Duplicate copies of a block, including indirect routes, cannot
        # bypass the per-section uniqueness check with a different node id.
        origins = {}
        for key in order:
            n = nodes[key]
            if n.kind == "transform":
                origins[key] = set().union(*(origins[e.source] for e in parents[key]))
            else:
                origins[key] = {(n.doc, n.block if n.kind == "block" else None)}
        assigned = defaultdict(set)
        for e in parents["output"]:
            if e.section is None:
                continue
            for doc, block in origins[e.source]:
                used = assigned[doc, e.section]
                if None in used or block in used or (block is None and used):
                    raise ValueError("Повторная связь с тем же разделом")
                used.add(block)
        return nodes, parents, order


class State(BaseModel):
    rev: int = 0
    docs: list[Id] = []
    sheets: list[Sheet] = []

    def check(self, files, *, previous_body=None):
        previous = None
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
            if not s.template or not files[s.template]["blocks"]:
                if s.template:
                    raise ValueError("В итоговом DOCX нет разделов")
                # Expired templates can be replaced without losing existing work.
                if s.nodes or s.edges:
                    if previous is None:
                        previous = {
                            item["id"]: item
                            for item in json.loads(previous_body or "{}").get(
                                "sheets", []
                            )
                        }
                    old = previous.get(s.id, {})
                    if not {n.id for n in s.nodes} <= {
                        n["id"] for n in old.get("nodes", [])
                    } or not {(e.id, e.source, e.target) for e in s.edges} <= {
                        (e["id"], e["source"], e["target"])
                        for e in old.get("edges", [])
                    }:
                        raise ValueError("Сначала выберите итоговый DOCX с разделами")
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
        self.template = s.template
        if not self.template:
            raise ValueError("Загрузите итоговый DOCX")
        self.nodes, self.parents, order = s.topology()
        self.routes = []
        self.refs = {self.template}
        ranks = {d: i for i, d in enumerate(state.docs)}
        seen = set()
        self.links = 0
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
                    self.links += 1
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
            # Stable sort preserves each section's edge order in the saved revision.
            if s.manual_order:
                self.routes.sort(key=lambda t: t[0].section)
            else:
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
        self.effects = []
        target = Source(path(self.template))
        writer = Writer(target)
        sources = {i: Source(path(i)) for i in self.refs if i != self.template}
        warnings = []
        if self.unused:
            warnings.append(
                f"Пропущено узлов без связи с итоговым документом — {self.unused}."
            )
        done = 0

        # Preflight the same fragment boundaries as execution. An AI request
        # may be chunked or retried but still represents one fragment.
        def evaluate(out, route, preview):
            dest = out.section
            heading = target.blocks[dest].title
            results = {}
            names = {}

            def apply(rule, parts, title, final=False):
                nonlocal done
                if preview:
                    return parts
                label = ai.RULES[rule.rule] + " · " + title + " → " + heading
                node_id = rule.id if isinstance(rule, Node) else rule.source
                progress(done, total, label, node_id)
                result = []
                before = after = changed = unchanged = 0
                for k, v, src in parts:
                    if k == "text":
                        if rule.rule != "direct":
                            texts = []
                            for chunk in chunks(v):
                                text = ai.transform(
                                    self.ai, rule, chunk, warnings, label
                                )
                                before += len(chunk)
                                after += len(text)
                                if text == chunk:
                                    unchanged += 1
                                else:
                                    changed += 1
                                texts.append(text)
                            v = "\n\n".join(texts)
                        if final:
                            done += 1
                            progress(done, total, label, node_id)
                    result.append((k, v, src))
                if rule.rule != "direct":
                    status = "empty"
                    if changed:
                        status = "partial" if unchanged else "changed"
                    elif unchanged:
                        status = "unchanged"
                    self.effects.append(
                        {
                            "node": node_id,
                            "edge": rule.id if isinstance(rule, Edge) else None,
                            "rule": rule.rule,
                            "section": dest,
                            "before": before,
                            "after": after,
                            "status": status,
                        }
                    )
                return result

            # Apply downstream object filters before splitting the text for AI.
            # Each output has its own route and can include different objects.
            allowed = {"output": (True, True)}
            filters = {}

            def propagate(edge):
                n = self.nodes[edge.source]
                tables, figures = allowed[edge.target]
                tables = tables and (n.tables if edge.tables is None else edge.tables)
                figures = figures and (
                    n.figures if edge.figures is None else edge.figures
                )
                filters[edge.id] = (tables, figures)
                prev_tables, prev_figures = allowed.get(edge.source, (False, False))
                allowed[edge.source] = (prev_tables or tables, prev_figures or figures)

            propagate(out)
            for stage in reversed(route):
                for edge in self.parents[stage.id]:
                    propagate(edge)

            def read(edge, results=results):
                n = self.nodes[edge.source]
                tables, figures = filters[edge.id]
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
                    items = list(
                        join_text(
                            part
                            for part in results[n.id]
                            if part[0] == "text"
                            or (tables if part[0] == "table" else figures)
                        )
                    )
                return items

            for n in route:
                if n.kind == "document":
                    names[n.id] = self.names[n.doc]
                    if not preview:
                        self.statuses[n.id] = "done"
                    if not preview and not any(b.parts for b in sources[n.doc].blocks):
                        warnings.append("Нет содержимого: " + names[n.id])
                    continue
                if n.kind == "block":
                    b = sources[n.doc].blocks[n.block]
                    names[n.id] = b.title
                    if not preview:
                        self.statuses[n.id] = "done"
                    if not preview and not b.parts:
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
            return apply(out, read(out), names[out.source], True)

        total = sum(
            k == "text"
            for out, route, _ in self.routes
            for k, _, _ in evaluate(out, route, True)
        )
        for out, route, _ in self.routes:
            before = len(warnings)
            parts = evaluate(out, route, False)
            if parts:
                writer.insert(out.section, parts)
            elif len(warnings) == before:
                warnings.append(
                    "Все объекты исключены · " + target.blocks[out.section].title
                )
        progress(done, total, "Сохранение DOCX", "output")
        target.doc.save(output)
        return list(dict.fromkeys(warnings))

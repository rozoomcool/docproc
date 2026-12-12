import re
from functools import lru_cache

from . import ai
from .word import Source, Writer


def chunks(s):
    buf = ""
    for para in s.split("\n\n"):
        if buf and len(buf) + 2 + len(para) > 6000:
            yield buf
            buf = ""
        while len(para) > 6000:
            pos = max(para.rfind(" ", 0, 6001), para.rfind("\n", 0, 6001))
            if pos < 3000:
                pos = 6000
            yield para[:pos]
            para = para[pos:].lstrip()
        buf = (buf + "\n\n" + para).strip()
    if buf:
        yield buf


def run(req, path, output, progress):
    target = Source(path(req.template))
    writer = Writer(target)

    @lru_cache(maxsize=3)
    def source(doc):
        return Source(path(doc))

    order = {d: i for i, d in enumerate(req.docs)}
    warnings = []
    work = []

    def rank(x):
        return order[x.doc], x.block

    for f in req.flows:
        if f.target >= len(target.blocks):
            raise ValueError("Раздел назначения не найден")
        for group in [f.inputs] if f.rule == "merge" else [[x] for x in f.inputs]:
            group = sorted(group, key=rank)
            work.append((f.target, rank(group[0]), f, group))
    work.sort(key=lambda t: (t[0], t[1]))

    def read(group):
        for x in group:
            src = source(x.doc)
            if x.block >= len(src.blocks):
                raise ValueError("Блок источника не найден")
            yield x, src, src.blocks[x.block]

    def prepare(flow, group):
        items = []
        for x, src, block in read(group):
            for k, v in block.fragments(x.tables, x.figures):
                items.append((k, v, src))
        if flow.rule == "direct":
            return items, []
        if flow.rule != "merge":
            return items, []
        # Replace objects with stable sentinels. Model never receives their contents.
        objs = []
        buf = []
        for k, v, src in items:
            if k == "text":
                if "[[OBJ:" in v:
                    raise ValueError("Источник содержит служебную метку [[OBJ:")
                buf.append(v)
            else:
                buf.append(f"[[OBJ:{len(objs)}]]")
                objs.append((k, v, src))
        if len(objs) == len(items):
            return items, []
        return [("text", c, None) for c in chunks("\n\n".join(buf))], objs

    total = 0
    for _, _, f, g in work:
        items, _objs = prepare(f, g)
        total += sum(k == "text" for k, v, src in items)
    done = 0
    for dest, _, f, g in work:
        titles = []
        for _, _, b in read(g):
            titles.append(b.title)
            if not b.parts:
                warnings.append("Нет содержимого: " + b.title)
        label = (
            ai.RULES[f.rule]
            + " · "
            + " + ".join(titles)
            + " → "
            + target.blocks[dest].title
        )
        progress(done, total, label)
        items, objects = prepare(f, g)
        parts = []
        for k, v, src in items:
            if k == "text":
                if f.rule != "direct":
                    v = "\n\n".join(
                        ai.transform(req.ai, f, part, warnings, label)
                        for part in chunks(v)
                    )
                done += 1
                progress(done, total, label)
            parts.append((k, v, src))
        if objects:
            combined = "\n".join(v for _, v, _ in parts)
            tokens = re.findall(r"\[\[OBJ:(\d+)\]\]", combined)
            if tokens != list(map(str, range(len(objects)))):
                raise ValueError(
                    "ИИ изменил порядок меток таблиц или рисунков. Повторите сборку или примените прямой перенос."
                )
            parts = []
            for i, chunk in enumerate(re.split(r"\[\[OBJ:\d+\]\]", combined)):
                if chunk.strip():
                    parts.append(("text", chunk.strip(), None))
                if i < len(objects):
                    parts.append(objects[i])
        if parts:
            writer.insert(dest, parts)
        elif all(b.parts for _, _, b in read(g)):
            warnings.append("Все объекты исключены: " + label)
    progress(done, total, "Сохранение DOCX")
    target.doc.save(output)
    return list(dict.fromkeys(warnings))

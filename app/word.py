"""Flat heading index and non-destructive WordprocessingML assembly."""

from collections import defaultdict
from copy import deepcopy
from dataclasses import dataclass, field
import re
from zipfile import ZipFile
from uuid import uuid4

from docx import Document
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.opc.constants import RELATIONSHIP_TYPE as RT
from docx.opc.part import Part
from docx.opc.packuri import PackURI
from docx.shared import Pt, Cm
from docx.enum.text import WD_ALIGN_PARAGRAPH


def w(tag):
    return qn("w:" + tag)


def value(el, path, default=""):
    node = el.find("/".join(w(x) for x in path.split("/"))) if el is not None else None
    return node.get(w("val"), default) if node is not None else default


def text(el):
    return "".join(
        (n.text or "") if n.tag == w("t") else "\t" if n.tag == w("tab") else "\n"
        for n in el.iter(w("t"), w("tab"), w("br"))
        if n.get(w("type")) not in ("page", "column")
    ).strip()


def graphic(el):
    return any(True for _ in el.iter(w("drawing"), w("pict"), w("object")))


def norm(s):
    return " ".join(s.casefold().split())


SIGN = {"составили", "согласовано"}


@dataclass
class Block:
    title: str
    number: str
    level: int
    anchor: object
    parts: list = field(default_factory=list)

    def meta(self):
        return dict(
            title=self.title,
            number=self.number,
            level=self.level,
            tables=sum(t == "table" for t, _ in self.parts),
            figures=sum(t == "figure" for t, _ in self.parts),
            empty=not self.parts,
            text="\n".join(
                p if k == "text" else " ".join(text(e) for e in p)
                for k, p in self.parts
            ),
        )

    def fragments(self, tables, figures):
        buf = []
        for kind, p in self.parts:
            if kind == "text":
                buf.append(p)
            elif tables if kind == "table" else figures:
                if buf:
                    yield "text", "\n\n".join(buf)
                    buf = []
                yield kind, p
        if buf:
            yield "text", "\n\n".join(buf)


class Source:
    def __init__(self, path):
        with ZipFile(path) as z:
            if (
                len(z.infolist()) > 12000
                or sum(i.file_size for i in z.infolist()) > 512 * 1024**2
            ):
                raise ValueError("Слишком большой распакованный DOCX")
            if (
                "word/document.xml" not in z.namelist()
                or "word/vbaProject.bin" in z.namelist()
            ):
                raise ValueError("Ожидается DOCX без макросов")
        self.doc = Document(path)
        self.styles = {
            s.get(w("styleId")): s for s in self.doc.styles.element.findall(w("style"))
        }
        self.info = {}
        self.numbers = {}
        self.counters = defaultdict(dict)
        for rel in self.doc.part.rels.values():
            if rel.reltype != RT.NUMBERING:
                continue
            root = rel.target_part.element
            abstract = {
                e.get(w("abstractNumId")): e for e in root.findall(w("abstractNum"))
            }
            for num in root.findall(w("num")):
                base = abstract.get(value(num, "abstractNumId"))
                if base is None:
                    continue
                levels = {
                    int(e.get(w("ilvl"))): [
                        value(e, "lvlText"),
                        int(value(e, "start", "1")),
                        value(e, "pStyle"),
                    ]
                    for e in base.findall(w("lvl"))
                }
                for ov in num.findall(w("lvlOverride")):
                    i = int(ov.get(w("ilvl")))
                    if i in levels:
                        levels[i][1] = int(
                            value(ov, "startOverride", str(levels[i][1]))
                        )
                self.numbers[num.get(w("numId"))] = levels
        self.blocks = []
        self.index()

    def style(self, sid):
        if sid in self.info:
            return self.info[sid]
        level = 0
        seen = set()
        name = num = ilvl = ""
        while sid in self.styles and sid not in seen:
            seen.add(sid)
            s = self.styles[sid]
            title = value(s, "name")
            name = (
                title
                if re.match(r"^(toc|оглавление)\s*\d", title, re.I)
                else name or title
            )
            m = re.fullmatch(r"(?:heading|заголовок)\s*([1-9])", title, re.I)
            depth = value(s, "pPr/outlineLvl")
            if not level:
                if depth.isdigit():
                    level = int(depth) + 1
                elif m:
                    level = int(m[1])
            num = num or value(s, "pPr/numPr/numId")
            ilvl = ilvl or value(s, "pPr/numPr/ilvl")
            sid = value(s, "basedOn")
        return (name, level if level <= 9 else 0, num, ilvl)

    def number(self, sid, nid, ilvl, level):
        levs = self.numbers.get(nid, {})
        if not levs:
            return ""
        idx = (
            int(ilvl)
            if ilvl
            else next((i for i, l in levs.items() if l[2] == sid), max(0, level - 1))
        )
        if idx not in levs:
            idx = 0
        if idx not in levs:
            return ""
        c = self.counters[nid]
        for j in list(c):
            if j > idx:
                del c[j]
        c[idx] = c.get(idx, levs[idx][1] - 1) + 1
        return (
            re.sub(
                r"%([1-9])",
                lambda m: str(
                    c.get(int(m[1]) - 1, levs.get(int(m[1]) - 1, ["", 1])[1])
                ),
                levs[idx][0],
            )
            .strip()
            .rstrip(".")
        )

    def index(self):
        body = self.doc.element.body
        toc = defaultdict(list)
        for p in body.iter(w("p")):
            sid = value(p, "pPr/pStyle")
            if sid not in self.info:
                self.info[sid] = self.style(sid)
            name = self.info[sid][0]
            if re.match(r"^(toc|оглавление)\s*\d", name, re.I):
                t = text(p)
                m = re.match(r"^(\d+(?:\.\d+)*)\.?\s+(.+?)(?:\t+\d+)?$", t)
                if m:
                    toc[norm(m[2])].append(m[1])
        block = None
        pending = False
        for e in body:
            if e.tag == w("tbl"):
                first = next(
                    (norm(text(cell)) for cell in e.iter(w("tc")) if text(cell)), ""
                )
                if block and not pending and not first.startswith(tuple(SIGN)):
                    parts = block.parts
                    caption = (
                        parts.pop()[1]
                        if parts
                        and parts[-1][0] == "caption"
                        and parts[-1][1] is e.getprevious()
                        else None
                    )
                    parts.append(
                        ("table", [caption, e] if caption is not None else [e])
                    )
                    block.anchor = e
                pending = False
                continue
            if e.tag != w("p"):
                continue
            sid = value(e, "pPr/pStyle")
            name, lvl, nid, il = self.info[sid]
            if re.match(r"^(toc|оглавление)\s*\d", name, re.I):
                continue
            t = text(e)
            if norm(t) in SIGN:
                pending = True
                continue
            img = graphic(e)
            if not t and not img:
                continue
            pending = False
            nid = value(e, "pPr/numPr/numId", nid)
            il = value(e, "pPr/numPr/ilvl", il)
            num = self.number(sid, nid, il, lvl) if nid and nid != "0" else ""
            if lvl and t:
                ns = toc[norm(t)]
                block = Block(t, ns.pop(0) if ns else num, lvl, e)
                self.blocks.append(block)
                continue
            if block is None:
                continue
            parts = block.parts
            block.anchor = e
            if img:
                parts.append(("figure", [e]))
            elif (
                re.match(r"^рисунок\s*\d", t, re.I)
                and parts
                and parts[-1][0] == "figure"
                and len(parts[-1][1]) == 1
                and not text(parts[-1][1][0])
            ):
                parts[-1][1].append(e)
            elif re.match(r"^таблица\s*\d", t, re.I):
                parts.append(("caption", e))
            else:
                if nid and nid != "0":
                    t = "– " + re.sub(r"^[-•–—]\s*", "", t)
                parts.append(("text", t))
        for b in self.blocks:
            b.parts = [
                ("text", text(p)) if k == "caption" else (k, p) for k, p in b.parts
            ]


class Writer:
    def __init__(self, target):
        self.target = target
        self.doc = target.doc
        self.ids = {
            value(s, "name").casefold(): i
            for i, s in target.styles.items()
            if value(s, "name")
        }
        self.used = set(target.styles)
        self.media = {}
        self.next_id = max(
            [0]
            + [
                int(e.get("id"))
                for e in self.doc.element.iter()
                if e.tag.endswith(("}docPr", "}cNvPr"))
                and (e.get("id") or "").isdigit()
            ]
        )

    def map_style(self, src, sid):
        s = src.styles.get(sid)
        if s is None:
            return sid
        name = value(s, "name", sid).casefold()
        if name in self.ids:
            return self.ids[name]
        dest = sid if sid not in self.used else "Copied" + uuid4().hex[:12]
        self.used.add(dest)
        self.ids[name] = dest
        node = deepcopy(s)
        node.set(w("styleId"), dest)
        node.attrib.pop(w("default"), None)
        for ref in node.iter(w("basedOn"), w("link"), w("next")):
            ref.set(w("val"), self.map_style(src, ref.get(w("val"))))
        for ref in list(node.iter(w("numPr"), w("sectPr"))):
            ref.getparent().remove(ref)
        self.doc.styles.element.append(node)
        return dest

    def relationship(self, src, rid):
        rel = src.doc.part.rels[rid]
        if rel.is_external:
            if rel.reltype != RT.HYPERLINK:
                raise ValueError("Внешнее изображение. Встройте его в исходный DOCX.")
            return self.doc.part.relate_to(
                rel.target_ref, RT.HYPERLINK, is_external=True
            )
        if rel.reltype != RT.IMAGE:
            raise ValueError(
                "Встроенная диаграмма или OLE-объект не поддерживается. Вставьте как рисунок."
            )
        part = rel.target_part
        if part not in self.media:
            name = PackURI("/word/media/" + uuid4().hex + "." + part.partname.ext)
            copy = Part(name, part.content_type, part.blob, self.doc.part.package)
            self.media[part] = self.doc.part.relate_to(copy, RT.IMAGE)
        return self.media[part]

    def object(self, src, el):
        node = deepcopy(el)
        remove = {
            w(k)
            for k in (
                "bookmarkStart",
                "bookmarkEnd",
                "commentReference",
                "commentRangeStart",
                "commentRangeEnd",
                "footnoteReference",
                "endnoteReference",
                "sectPr",
                "numPr",
                "lastRenderedPageBreak",
            )
        }
        for x in list(node.iter()):
            if x.tag in remove:
                x.getparent().remove(x)
                continue
            if x.tag in (w("pStyle"), w("rStyle"), w("tblStyle")) and x.get(w("val")):
                x.set(w("val"), self.map_style(src, x.get(w("val"))))
            if x.tag.endswith(("}docPr", "}cNvPr")):
                self.next_id += 1
                x.set("id", str(self.next_id))
            if x.tag == w("fldChar") and x.get(w("fldCharType")) == "begin":
                x.set(w("fldLock"), "true")
            for key, rid in list(x.attrib.items()):
                if (
                    key.startswith(
                        "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}"
                    )
                    and rid
                ):
                    x.set(key, self.relationship(src, rid))
        return node

    def paragraph(self, t):
        p = self.doc.add_paragraph()
        f = p.paragraph_format
        f.line_spacing = Pt(18)
        f.left_indent = f.right_indent = f.space_before = f.space_after = Pt(0)
        f.first_line_indent = Cm(1.25)
        p.alignment = WD_ALIGN_PARAGRAPH.JUSTIFY
        r = p.add_run(t.strip().replace("—", "–"))
        r.font.name = "Times New Roman"
        r.font.size = Pt(14)
        fonts = r._r.rPr.rFonts
        for k in ("cs", "eastAsia"):
            fonts.set(w(k), "Times New Roman")
        return p._p

    def insert(self, idx, parts):
        b = self.target.blocks[idx]
        anchor = b.anchor
        # A page or section break attached to the last paragraph must follow the insertion.
        tail = None
        if anchor.tag == w("p"):
            sec = anchor.find(w("pPr") + "/" + w("sectPr"))
            breaks = [
                n
                for n in anchor.iter(w("br"))
                if n.get(w("type")) == "page"
                and not any(v.tag == w("t") and v.text for v in n.itersiblings())
                and not any(text(x) for x in n.getparent().itersiblings())
            ]
            if sec is not None or breaks:
                tail = OxmlElement("w:p")
                if sec is not None:
                    pr = OxmlElement("w:pPr")
                    pr.append(sec)
                    tail.append(pr)
                for br in breaks:
                    run = OxmlElement("w:r")
                    run.append(br)
                    tail.append(run)
                anchor.addnext(tail)
        for kind, data, src in parts:
            nodes = (
                [self.paragraph(line) for line in data.splitlines() if line.strip()]
                if kind == "text"
                else [self.object(src, x) for x in data]
            )
            for new in nodes:
                anchor.addnext(new)
                anchor = new
        b.anchor = anchor

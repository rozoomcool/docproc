"""Check the files distributed with the project against the Word parser."""

import csv
import json
import re
from collections import defaultdict
from pathlib import Path

from app.word import Source

KIT = Path(__file__).resolve().parents[2] / "test materials"


def test_sections_match_reference():
    folder = KIT / "05_Подразделы"
    expected = defaultdict(list)
    with (folder / "Эталон.csv").open(encoding="utf-8-sig", newline="") as stream:
        for row in csv.DictReader(stream, delimiter=";"):
            expected[row["Файл"]].append(row)
    assert len(expected) == 6
    assert sum(map(len, expected.values())) == 1332
    for filename, rows in expected.items():
        blocks = Source(folder / filename).blocks
        assert len(rows) == len(blocks)
        for pos, (row, block) in enumerate(zip(rows, blocks), 1):
            meta = block.meta()
            assert int(row["Позиция"]) == pos
            assert meta["title"] == row["Заголовок"]
            assert meta["number"] == row["Номер"]
            assert meta["level"] == int(row["Уровень"])
            assert meta["tables"] == int(row["Таблицы"])
            assert meta["figures"] == int(row["Рисунки"])
            assert meta["empty"] == (row["Пустой"] == "Да")
            codes = re.findall(r"[РКФИШЗ]-\d{4}", meta["text"])
            assert codes == ([row["Метка"]] if row["Метка"] else [])


def test_sample_schemes_reference_real_sections():
    documents = {}
    for folder in ("01_Исходники", "02_Шаблоны", "03_Нагрузка"):
        for path in (KIT / folder).glob("*.docx"):
            docs = Source(path).blocks
            assert len(docs) == int(path.stem.split("_")[-1])
            documents[path.name] = [b.title for b in docs]
    assert len(documents) == 7
    schemes = sorted((KIT / "04_Схемы").glob("*.json"))
    assert len(schemes) == 3
    for path, count in zip(schemes, [4, 10, 1000]):
        sheet = json.loads(path.read_text(encoding="utf-8"))
        assert len(sheet["edges"]) == count
        for node in sheet["nodes"]:
            name = sheet["sources"][node["source"] - 1]
            assert documents[name][node["index"]] == node["title"]
        for edge in sheet["edges"]:
            if ref := edge["section"]:
                assert documents[sheet["template"]][ref["index"]] == ref["title"]

"""Round-trip checks for the DOCX rules in sections 4.2.2, 4.2.5 and 4.2.6."""

from docx import Document
from docx.enum.style import WD_STYLE_TYPE
from docx.enum.text import WD_BREAK

from app.word import Source, Writer, w


def parse(doc, tmp_path):
    path = tmp_path / "input.docx"
    doc.save(path)
    return Source(path)


def test_toc_number_takes_priority_and_unmatched_heading_uses_counter(tmp_path):
    doc = Document()
    toc = doc.styles.add_style("TOC 1", WD_STYLE_TYPE.PARAGRAPH)
    entry = doc.styles.add_style("Пункт содержания", WD_STYLE_TYPE.PARAGRAPH)
    entry.base_style = toc
    doc.add_paragraph("7.2\tПорядок запуска\t34", entry)

    # Both headings belong to the same native Word decimal list.
    num_id = doc.styles["List Number"].element.pPr.numPr.numId.val
    for title in ("Порядок запуска", "Остановка"):
        p = doc.add_heading(title, 1)
        p._p.get_or_add_pPr().get_or_add_numPr().get_or_add_numId().val = num_id

    blocks = parse(doc, tmp_path).blocks
    assert [(b.title, b.number) for b in blocks] == [
        ("Порядок запуска", "7.2"),
        ("Остановка", "2"),
    ]


def test_only_immediately_adjacent_table_caption_is_removed(tmp_path):
    doc = Document()
    doc.add_heading("Условия", 1)
    doc.add_paragraph("Таблица 1 содержит исходные данные.")
    doc.add_paragraph()
    doc.add_table(1, 1).cell(0, 0).text = "Первая"
    doc.add_paragraph("Таблица 2 – Параметры")
    doc.add_table(1, 1).cell(0, 0).text = "Вторая"
    doc.add_paragraph("После таблиц")

    block = parse(doc, tmp_path).blocks[0]
    assert block.meta()["tables"] == 2
    assert list(block.fragments(tables=False, figures=True)) == [
        ("text", "Таблица 1 содержит исходные данные.\n\nПосле таблиц")
    ]


def test_empty_heading_and_native_lists_do_not_split_block(tmp_path):
    doc = Document()
    doc.add_heading("Условия", 1)
    doc.add_heading("  ", 2)
    doc.add_paragraph("Первый", "List Bullet")
    doc.add_paragraph("Второй", "List Number")
    doc.add_heading("Старт", 3)
    first, second = parse(doc, tmp_path).blocks
    assert list(first.fragments(True, True)) == [("text", "– Первый\n\n– Второй")]
    assert second.meta()["empty"]


def test_multiple_insertions_precede_trailing_page_break_and_empty_paragraph(tmp_path):
    doc = Document()
    doc.add_heading("Раздел", 1)
    doc.add_paragraph("Было").add_run().add_break(WD_BREAK.PAGE)
    doc.add_paragraph()
    doc.add_heading("Следующий", 2)
    target = parse(doc, tmp_path)
    writer = Writer(target)
    for line in ("Один", "Два"):
        writer.insert(0, [("text", line, None)])

    output = tmp_path / "output.docx"
    target.doc.save(output)
    paragraphs = Document(output).paragraphs
    assert [p.text for p in paragraphs] == [
        "Раздел",
        "Было",
        "Один",
        "Два",
        "",
        "",
        "Следующий",
    ]
    assert next(paragraphs[4]._p.iter(w("br"))).get(w("type")) == "page"

"""Small, synthetic inputs shared by the demo and regression tests."""

from io import BytesIO
from pathlib import Path
from docx import Document
from docx.shared import Cm
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[1] / "frontend" / "static" / "samples"
ROOT.mkdir(exist_ok=True, parents=True)


def write(name, items):
    doc = Document()
    doc.add_heading(name, 0)
    doc.sections[0].footer.paragraphs[0].text = "Учебный пример · Связка"
    for title, paragraphs in items:
        doc.add_heading(title, 1)
        for t in paragraphs:
            if t == "TABLE":
                doc.add_paragraph("Таблица 1 – Параметры рабочего места", "Caption")
                table = doc.add_table(rows=3, cols=2)
                table.style = "Table Grid"
                for row, line in zip(
                    table.rows,
                    [
                        ("Параметр", "Значение"),
                        ("Оперативная память", "8 ГБ"),
                        ("Диск", "2 ГБ"),
                    ],
                ):
                    for cell, s in zip(row.cells, line):
                        cell.text = s
            elif t == "IMAGE":
                buf = BytesIO()
                image = Image.new("RGB", (640, 180), "#f3f6fb")
                draw = ImageDraw.Draw(image)
                draw.rounded_rectangle((36, 30, 604, 150), 18, "#ffffff", "#b4c6ff", 3)
                for x in [125, 320, 515]:
                    if x < 515:
                        draw.line((x, 90, x + 195, 90), "#2851e7", 6)
                    draw.ellipse((x - 30, 60, x + 30, 120), "#2851e7")
                    draw.line([(x - 14, 90), (x - 4, 100), (x + 15, 80)], "white", 6)
                image.save(buf, "PNG")
                buf.seek(0)
                doc.add_picture(buf, width=Cm(12))
                doc.add_paragraph("Рисунок 1 – Этапы запуска", "Caption")
            else:
                doc.add_paragraph(t)
    doc.save(ROOT / (name + ".docx"))


write(
    "Техническое задание",
    [
        (
            "Назначение системы",
            [
                "Приложение предназначено для сборки документации из нескольких файлов DOCX."
            ],
        ),
        (
            "Требования к компьютеру",
            [
                "Для запуска приложения требуется компьютер под управлением Windows 10 или Windows 11.",
                "TABLE",
            ],
        ),
        (
            "Режимы работы",
            ["Поддерживаются локальный режим и работа в сети организации."],
        ),
        ("Надёжность", ["После сбоя файлы пользователя должны оставаться доступными."]),
    ],
)
write(
    "Регламент",
    [
        (
            "Первый запуск",
            [
                "Перед первым запуском проверьте версию Windows. Запустите приложение и дождитесь открытия браузера."
            ],
        ),
        (
            "Проверка запуска",
            [
                "Убедитесь, что все этапы отмечены, как показано на рисунке 1.",
                "IMAGE",
                "Откройте рабочий проект.",
            ],
        ),
        (
            "Восстановление",
            [
                "После перезапуска проверьте статус задания и повторите сборку при необходимости."
            ],
        ),
    ],
)
write(
    "Руководство",
    [
        ("Введение", []),
        ("Условия запуска", []),
        ("Проверка", []),
        ("Восстановление", []),
    ],
)

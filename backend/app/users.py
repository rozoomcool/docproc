"""Provision isolated practice accounts on the host, never over HTTP."""

from contextlib import closing
import csv
import os
import secrets
import sqlite3
from uuid import uuid4

from .workspace import password

NAMES = (
    "Анна Белова",
    "Илья Волков",
    "Вера Орлова",
    "Максим Лебедев",
    "Софья Морозова",
    "Денис Крылов",
    "Елена Зайцева",
    "Марк Павлов",
    "Ирина Лукина",
    "Лев Громов",
    "Мария Соколова",
    "Антон Белов",
    "Ольга Борисова",
    "Даниил Зуев",
    "Полина Голубева",
    "Никита Миронов",
    "Лидия Тихонова",
    "Роман Жуков",
    "Ксения Егорова",
    "Юрий Романов",
)


def provision(data, count):
    if not 1 <= count <= 200:
        raise ValueError("Число учебных участников должно быть от 1 до 200")
    with closing(sqlite3.connect(data / "app.sqlite")) as db, db:
        db.execute("begin immediate")
        db.execute(
            "create table if not exists trainees (number integer primary key, uid text unique, team text not null)"
        )
        start = (
            db.execute("select coalesce(max(number),0) from trainees").fetchone()[0] + 1
        )
        if start > count:
            return
        path = data / f"Участники_{start:02d}-{count:02d}.tsv"
        if start == 1:
            team = uuid4().hex
        else:
            team = db.execute("select team from trainees where number=1").fetchone()[0]
        rows = []
        for number in range(start, count + 1):
            name = NAMES[number - 1] if number <= len(NAMES) else f"Участник {number}"
            email = f"test{number:02d}@docproc.test"
            uid, salt, secret = uuid4().hex, secrets.token_hex(16), secrets.token_hex(8)
            db.execute(
                "insert into accounts values(?,?,?,?,?)",
                (uid, name, email, salt, password(secret, salt)),
            )
            db.execute("insert into trainees values(?,?,?)", (number, uid, team))
            if number == 1:
                db.execute(
                    "insert into teams values(?,?,?,0)", (team, "Учебная команда", uid)
                )
                db.execute(
                    "insert into projects values(?,?,?,0,'{}')",
                    (uuid4().hex, team, "Пример совместной работы"),
                )
            db.execute("insert into members values(?,?)", (team, uid))
            rows.append((name, email, secret))
        # Keep the initial handout outside the public web directory. Removing it never resets access.
        with os.fdopen(
            os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600),
            "w",
            encoding="utf-8-sig",
            newline="",
        ) as f:
            writer = csv.writer(f, delimiter="\t")
            writer.writerow(("Имя", "Почта", "Пароль"))
            writer.writerows(rows)

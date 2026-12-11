from contextlib import asynccontextmanager, closing
from pathlib import Path
from concurrent.futures import ThreadPoolExecutor
from threading import Thread, Event, RLock
from uuid import uuid4
import hashlib, json, os, re, sqlite3, time
from fastapi import FastAPI, UploadFile, Header, HTTPException, Depends, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from . import ai, build
from .word import Source

ROOT = Path(__file__).resolve().parents[1]
DATA = Path(os.environ.get("DATA_DIR", Path.home() / ".docflow")).resolve()
DATA.mkdir(exist_ok=True, parents=True, mode=0o700)
DAYS = int(os.getenv("KEEP_DAYS", "30"))
WORKERS = int(os.getenv("JOBS", "2"))
lock = RLock()
pool = ThreadPoolExecutor(max_workers=WORKERS)
active = {}


def sql(statement, *args):
    with closing(sqlite3.connect(DATA / "app.sqlite", timeout=30)) as db:
        db.row_factory = sqlite3.Row
        rows = [dict(r) for r in db.execute(statement, args)]
        db.commit()
        return rows


def path(i):
    if not re.fullmatch("[0-9a-f]{32}", i):
        raise ValueError("Неверный номер файла")
    return DATA / (i + ".docx")


def expire():
    with lock:
        cutoff = time.time() - 86400 * DAYS
        for row in sql("select id from files where created<?", cutoff):
            delete(row["id"])
        for row in sql(
            "select id from jobs where created<? and state in ('done','error')", cutoff
        ):
            sql("delete from jobs where id=?", row["id"])
            path(row["id"]).unlink(missing_ok=True)


def delete(i):
    sql("delete from files where id=?", i)
    if not active.get(i):
        path(i).unlink(missing_ok=True)


@asynccontextmanager
async def lifespan(app):
    sql(
        "create table if not exists files(id text primary key,owner text,name text,created real,blocks integer)"
    )
    sql("""create table if not exists jobs(id text primary key,owner text,name text,created real,started real,
         ended real,state text,step text,done integer,total integer,links integer,warnings text)""")
    sql(
        "update jobs set state='error',step='Перезапуск приложения прервал задание',ended=? where state in ('queued','running')",
        time.time(),
    )
    expire()
    stop = Event()

    def cleanup():
        while not stop.wait(3600):
            expire()

    Thread(target=cleanup, daemon=True).start()
    yield
    stop.set()


app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)


@app.middleware("http")
async def secure(request: Request, call_next):
    if request.url.path.startswith("/api/"):
        origin = request.headers.get("origin")
        if origin and origin.split("://")[-1] != request.headers.get("host"):
            return JSONResponse({"detail": "Другой источник запроса"}, 403)
    r = await call_next(request)
    r.headers["Cache-Control"] = "no-store"
    r.headers["Content-Security-Policy"] = (
        "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; object-src 'none'"
    )
    r.headers["X-Content-Type-Options"] = "nosniff"
    return r


@app.exception_handler(RequestValidationError)
def invalid(request, e):
    return JSONResponse(
        {"detail": "Некорректные данные. Проверьте заголовки, связи и настройки."}, 422
    )


@app.exception_handler(ValueError)
def bad(request, e):
    return JSONResponse({"detail": str(e)[:400]}, 400)


def owner(x_workspace: str = Header()):
    if not re.fullmatch("[0-9a-f]{64}", x_workspace):
        raise HTTPException(403, "Неверная сессия")
    return hashlib.sha256(x_workspace.encode()).hexdigest()


@app.get("/api/config")
def config():
    return dict(
        model=ai.DEFAULT_MODEL,
        url=ai.DEFAULT_URL,
        days=DAYS,
        server=os.getenv("SERVER") == "1",
    )


@app.post("/api/docs")
def upload(file: UploadFile, user=Depends(owner)):
    name = (file.filename or "").replace("\\", "/").split("/")[-1]
    if not name.lower().endswith(".docx"):
        raise ValueError("Загрузите файл в формате DOCX")
    if (file.size or 0) > 128 * 1024**2:
        raise ValueError("Размер DOCX превышает 128 МБ")
    uid = uuid4().hex
    try:
        path(uid).write_bytes(file.file.read())
        source = Source(path(uid))
        blocks = [b.meta() for b in source.blocks]
        sql(
            "insert into files values(?,?,?,?,?)",
            uid,
            user,
            name,
            time.time(),
            len(blocks),
        )
        return dict(id=uid, name=name, blocks=blocks)
    except Exception:
        path(uid).unlink(missing_ok=True)
        raise ValueError(
            "Не удалось открыть DOCX. Проверьте формат, целостность и защиту файла."
        ) from None


@app.get("/api/docs")
def files(user=Depends(owner)):
    return [x["id"] for x in sql("select id from files where owner=?", user)]


@app.delete("/api/docs/{uid}")
def remove(uid: str, user=Depends(owner)):
    with lock:
        if sql("select id from files where owner=? and id=?", user, uid):
            delete(uid)
    return {}


@app.post("/api/test")
def test(cfg: ai.Settings, user=Depends(owner)):
    return {
        "answer": ai.call(
            cfg, [{"role": "user", "content": "Ответь одним словом: готово"}]
        )[:250]
    }


@app.post("/api/models")
def models(cfg: ai.Settings, user=Depends(owner)):
    return ai.call(cfg)


def task(uid, req, refs):
    def progress(done, total, step):
        sql("update jobs set done=?,total=?,step=? where id=?", done, total, step, uid)

    try:
        sql(
            "update jobs set started=?,state='running',step='Разбор документов' where id=?",
            time.time(),
            uid,
        )
        warnings = build.run(req, path, path(uid), progress)
        sql(
            "update jobs set ended=?,state='done',step='Документ готов',warnings=? where id=?",
            time.time(),
            json.dumps(warnings),
            uid,
        )
    except Exception as e:
        path(uid).unlink(missing_ok=True)
        msg = (
            str(e)
            if isinstance(e, ValueError)
            else "Ошибка сборки DOCX. Проверьте файлы и вложенные объекты."
        )
        key = req.ai.key.get_secret_value()
        if key:
            msg = msg.replace(key, "***")
        sql(
            "update jobs set ended=?,state='error',step=? where id=?",
            time.time(),
            msg[:500],
            uid,
        )
    finally:
        with lock:
            for i in refs:
                active[i] -= 1
                if not active[i]:
                    del active[i]
                    if not sql("select id from files where id=?", i):
                        path(i).unlink(missing_ok=True)


@app.post("/api/jobs")
def submit(req: ai.Request, user=Depends(owner)):
    with lock:
        docs = {
            x["id"]: x
            for x in sql("select id,name,blocks from files where owner=?", user)
        }
        refs = set(req.docs + [req.template])
        if not refs <= docs.keys() or req.template in req.docs:
            raise ValueError("Проверьте исходные документы и шаблон")
        pairs = set()
        for f in req.flows:
            if f.target >= docs[req.template]["blocks"]:
                raise ValueError("Укажите целевой заголовок")
            for x in f.inputs:
                if x.doc not in req.docs or x.block >= docs[x.doc]["blocks"]:
                    raise ValueError("Не найден исходный блок")
                pair = (x.doc, x.block, f.target)
                if pair in pairs:
                    raise ValueError(
                        "Повторная связь с тем же разделом. Удалите дубликат."
                    )
                pairs.add(pair)
            if f.rule != "direct":
                ai.endpoint(req.ai)
                if not req.ai.model.strip():
                    raise ValueError("Укажите модель")
            if f.rule == "custom" and not f.instruction.strip():
                raise ValueError("Введите правило преобразования")
        uid = uuid4().hex
        name = docs[req.template]["name"][:-5] + "_итог.docx"
        sql(
            "insert into jobs values(?,?,?,?,null,null,'queued','В очереди',0,0,?,'[]')",
            uid,
            user,
            name,
            time.time(),
            len(pairs),
        )
        for i in refs:
            active[i] = active.get(i, 0) + 1
        pool.submit(task, uid, req, refs)
        return {"id": uid}


@app.get("/api/jobs")
def jobs(user=Depends(owner)):
    rows = sql(
        "select *, (select count(*) from jobs q where q.state='queued' and q.created<=j.created) as position from jobs j where owner=? order by created desc",
        user,
    )
    for r in rows:
        del r["owner"]
        r["warnings"] = json.loads(r["warnings"])
        r["seconds"] = int((r["ended"] or time.time()) - (r["started"] or r["created"]))
    return rows


@app.get("/api/jobs/{uid}")
def download(uid: str, user=Depends(owner)):
    rows = sql(
        "select name from jobs where owner=? and id=? and state='done'", user, uid
    )
    if not rows or not path(uid).exists():
        raise HTTPException(404, "Файл недоступен")
    return FileResponse(path(uid), filename=rows[0]["name"])


@app.delete("/api/jobs/{uid}")
def discard(uid: str, user=Depends(owner)):
    if sql(
        "delete from jobs where owner=? and id=? and state in ('done','error') returning id",
        user,
        uid,
    ):
        path(uid).unlink(missing_ok=True)
    return {}


app.mount("/", StaticFiles(directory=ROOT / "static", html=True), name="web")

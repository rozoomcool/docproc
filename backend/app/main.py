import asyncio
import json
import os
import re
import sqlite3
import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager, closing
from pathlib import Path
from threading import Event, RLock, Thread
from urllib.parse import urlsplit
from uuid import uuid4

from fastapi import Depends, FastAPI, Form, Header, HTTPException, Request, UploadFile
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles

from . import ai, build, graph, keybox
from .word import Source
from .workspace import Workspace, cloud

STATIC = Path(__file__).resolve().parents[2] / "frontend" / "static"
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


workspace = Workspace(sql, lock)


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
    workspace.forget(i)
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
    if cloud() and not os.getenv("SUPABASE_PUBLISHABLE_KEY"):
        raise RuntimeError(
            "Укажите SUPABASE_PUBLISHABLE_KEY для выбранного SUPABASE_URL"
        )
    if os.getenv("SUPABASE_PUBLISHABLE_KEY", "").startswith("sb_secret_"):
        raise RuntimeError(
            "Секретный ключ нельзя использовать как публичный ключ Supabase"
        )
    workspace.loop = asyncio.get_running_loop()
    workspace.init()
    if ai.server_mode() and not cloud() and int(os.getenv("TEST_USERS", "0")):
        from .users import provision

        provision(DATA, int(os.environ["TEST_USERS"]))
    for col in ("sheet", "node", "rev", "nodes", "effects"):
        if col not in [r["name"] for r in sql("pragma table_info(jobs)")]:
            sql(f"alter table jobs add column {col} text")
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
    if ai.server_mode() and request.url.path == "/legacy.html":
        return RedirectResponse("/")
    if request.url.path.startswith("/api/"):
        origin = request.headers.get("origin")
        if origin and origin.split("://")[-1] != request.headers.get("host"):
            return JSONResponse({"detail": "Другой источник запроса"}, 403)
    r = await call_next(request)
    r.headers["Cache-Control"] = "no-store"
    remote = (
        (
            " "
            + cloud()
            + " "
            + cloud().replace("https://", "wss://").replace("http://", "ws://")
        )
        if cloud()
        else ""
    )
    r.headers["Content-Security-Policy"] = (
        "connect-src 'self'" + remote + "; "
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


app.include_router(workspace.router)
owner = workspace.owner


@app.get("/api/config")
def config():
    settings = ai.job_settings(ai.Settings())
    server = ai.server_mode()
    if server:
        try:
            host = urlsplit(ai.endpoint(settings)).hostname if settings.model else ""
        except ValueError:
            host = ""
    return dict(
        model=settings.model,
        url="" if server else settings.url,
        ai_host=host if server else "",
        no_thinking=settings.no_thinking,
        container=os.getenv("DOCPROC_CONTAINER") == "1",
        days=DAYS,
        server=server,
        supabase=cloud(),
        publishable=os.getenv("SUPABASE_PUBLISHABLE_KEY", "") if cloud() else "",
    )


@app.post("/api/docs")
def upload(file: UploadFile, local_index: str = Form(""), user=Depends(owner)):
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
        sql(
            "insert into metadata values(?,?)",
            uid,
            json.dumps(blocks, ensure_ascii=False),
        )
        different = False
        if local_index:
            try:
                different = json.loads(local_index) != [b["title"] for b in blocks]
            except ValueError:
                different = True
        return dict(id=uid, name=name, blocks=blocks, corrected=different)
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


@app.post("/api/ai-key")
def issue_key(user=Depends(workspace.principal)):
    return keybox.issue(user)


@app.post("/api/test")
def test(cfg: ai.Settings | None = None, user=Depends(owner)):
    active = ai.job_settings(cfg or ai.Settings(), user, "test")
    answer = ai.call(
        active, [{"role": "user", "content": "Ответь одним словом: готово"}]
    )
    return {
        "answer": answer[:250],
        "warning": active._notice,
        "reasoning": active._confirmed,
    }


@app.post("/api/models")
def models(cfg: ai.Settings, user=Depends(owner)):
    if ai.server_mode() and cfg.provider == "default":
        raise HTTPException(403, "Выберите серверное или личное подключение")
    return ai.call(ai.job_settings(cfg, user, "models"))


def task(uid, req, refs, project=None):
    nodes = getattr(req, "statuses", {})
    previous = None
    last_sent = 0.0

    def progress(done, total, step, node=None):
        nonlocal previous, last_sent
        if previous:
            nodes[previous] = "done"
        if node:
            nodes[node] = "running"
        previous = node
        sql(
            "update jobs set done=?,total=?,step=?,node=?,nodes=? where id=?",
            done,
            total,
            step,
            node,
            json.dumps(nodes),
            uid,
        )
        if project and time.monotonic() - last_sent > 0.4:
            workspace.notify(project, {"jobs": True})
            last_sent = time.monotonic()

    try:
        sql(
            "update jobs set started=?,state='running',step='Разбор документов' where id=?",
            time.time(),
            uid,
        )
        warnings = (
            req.run(path, path(uid), progress)
            if isinstance(req, graph.Plan)
            else build.run(req, path, path(uid), progress)
        )
        sql(
            "update jobs set ended=?,state='done',step='Документ готов',warnings=?,nodes=?,effects=? where id=?",
            time.time(),
            json.dumps(warnings),
            json.dumps({k: "done" for k in nodes}),
            json.dumps(getattr(req, "effects", [])),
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
        if previous:
            nodes[previous] = "error"
        sql(
            "update jobs set ended=?,state='error',step=?,nodes=? where id=?",
            time.time(),
            msg[:500],
            json.dumps(nodes),
            uid,
        )
    finally:
        if project:
            workspace.notify(project, {"jobs": True})
        with lock:
            for i in refs:
                active[i] -= 1
                if not active[i]:
                    del active[i]
                    if not sql("select id from files where id=?", i):
                        path(i).unlink(missing_ok=True)


@app.post("/api/run")
def run(
    body: graph.Start, x_project: str = Header(), user=Depends(workspace.principal)
):
    body.ai = ai.job_settings(body.ai, user, "run")
    with lock:
        state = workspace.read(x_project, user)
        if state.rev != body.rev:
            raise HTTPException(
                409, "Команда изменила схему. Проверьте ее и запустите еще раз."
            )
        project_owner = "p:" + x_project
        files = {
            r["id"]: r
            for r in sql(
                "select id,name,blocks from files where owner=?", project_owner
            )
        }
        state.check(files)
        plan = graph.Plan(state, body, files)
        base = files[plan.template]["name"][:-5]
        uid = uuid4().hex
        sql(
            """insert into jobs(id,owner,name,created,state,step,done,total,links,warnings,sheet,rev,nodes)
             values(?,?,?,?,'queued','В очереди',0,0,?,'[]',?,?,?)""",
            uid,
            project_owner,
            base + "_итог.docx",
            time.time(),
            plan.links,
            body.sheet,
            str(body.rev),
            json.dumps(plan.statuses),
        )
        for i in plan.refs:
            active[i] = active.get(i, 0) + 1
        pool.submit(task, uid, plan, plan.refs, x_project)
        workspace.notify(x_project, {"jobs": True})
        return {"id": uid}


@app.post("/api/jobs")
def submit(req: ai.Request, user=Depends(owner)):
    req.ai = ai.job_settings(req.ai, user, "jobs")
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
            "insert into jobs(id,owner,name,created,started,ended,state,step,done,total,links,warnings) values(?,?,?,?,null,null,'queued','В очереди',0,0,?,'[]')",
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
        r["effects"] = json.loads(r["effects"] or "[]")
        r["nodes"] = json.loads(r["nodes"] or "{}")
        if r["state"] == "error":
            r["nodes"] = {
                k: ("error" if v == "running" else v) for k, v in r["nodes"].items()
            }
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


if os.getenv("API_ONLY") != "1":
    app.mount("/", StaticFiles(directory=STATIC, html=True), name="web")

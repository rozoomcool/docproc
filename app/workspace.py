"""Accounts, membership, optimistic revisions and ephemeral project channels."""

import asyncio
import hashlib
import hmac
import json
import os
import re
import secrets
import sqlite3
import time
from uuid import uuid4

import httpx
from fastapi import (
    APIRouter,
    Depends,
    Header,
    HTTPException,
    WebSocket,
    WebSocketDisconnect,
)
from pydantic import BaseModel, Field

from .graph import Id, Name, State


def cloud():
    if os.getenv("SERVER") == "1" and os.getenv("SUPABASE_URL"):
        return os.environ["SUPABASE_URL"].rstrip("/")
    return ""


def digest(text):
    return hashlib.sha256(text.encode()).hexdigest()


def password(value, salt):
    return hashlib.scrypt(value.encode(), salt=salt.encode(), n=16384, r=8, p=1).hex()


class Credentials(BaseModel):
    email: str = Field(max_length=250)
    password: str = Field(min_length=8, max_length=512)
    name: str = Field(default="", max_length=60)


class Named(BaseModel):
    name: Name


class Project(Named):
    team: Id


class Join(BaseModel):
    code: str


class Workspace:
    def __init__(self, sql, lock):
        self.sql = sql
        self.lock = lock
        self.rooms = {}
        self.router = APIRouter(prefix="/api")
        self.routes()

    def init(self):
        for table in (
            "accounts(id text primary key,name text,email text unique,salt text,pw text)",
            "sessions(token text primary key,uid text,expires real)",
            "teams(id text primary key,name text,creator text,personal integer)",
            "members(team text,uid text,primary key(team,uid))",
            "invites(code text primary key,team text,expires real)",
            "projects(id text primary key,team text,name text,rev integer,body text)",
            "metadata(id text primary key,blocks text)",
        ):
            self.sql("create table if not exists " + table)
        for t in ("sessions", "invites"):
            self.sql(f"delete from {t} where expires<?", time.time())

    def identity(self, local, authorization):
        token = authorization.removeprefix("Bearer ")
        if os.getenv("SERVER") != "1":
            if not re.fullmatch(r"[a-f0-9]{64}", local):
                raise HTTPException(403, "Неверная сессия")
            uid = digest(local)
            name = "Участник " + uid[:4]
        elif not token:
            raise HTTPException(401, "Войдите в аккаунт")
        elif cloud():
            try:
                response = httpx.get(
                    cloud() + "/auth/v1/user",
                    headers={
                        "apikey": os.environ["SUPABASE_PUBLISHABLE_KEY"],
                        "Authorization": "Bearer " + token,
                    },
                    timeout=8,
                )
            except httpx.HTTPError:
                raise HTTPException(503, "Сервис авторизации недоступен") from None
            if not response.is_success:
                raise HTTPException(401, "Сессия истекла")
            data = response.json()
            uid = data["id"]
            name = str(
                (data.get("user_metadata") or {}).get("name")
                or data.get("email")
                or uid
            )[:60]
        else:
            rows = self.sql(
                "select uid from sessions where token=? and expires>?",
                digest(token),
                time.time(),
            )
            if not rows:
                raise HTTPException(401, "Сессия истекла")
            return rows[0]["uid"]
        self.sql("insert or ignore into accounts(id,name) values(?,?)", uid, name)
        return uid

    def project(self, pid, user):
        rows = self.sql(
            "select p.* from projects p join members m on m.team=p.team where p.id=? and m.uid=?",
            pid,
            user,
        )
        if not rows:
            raise HTTPException(403, "Нет доступа к проекту")
        return rows[0]

    def read(self, pid, user):
        row = self.project(pid, user)
        return State(rev=row["rev"], **json.loads(row["body"]))

    def store(self, pid, state):
        rows = self.sql(
            "update projects set body=?,rev=rev+1 where id=? and rev=? returning rev",
            state.model_dump_json(exclude={"rev"}),
            pid,
            state.rev,
        )
        if not rows:
            raise HTTPException(409, "Схема изменилась")
        self.notify(pid, {"rev": rows[0]["rev"]})
        return rows[0]

    def forget(self, uid):
        self.sql("delete from metadata where id=?", uid)
        for row in self.sql(
            "select p.* from projects p join files f on f.owner='p:'||p.id where f.id=?",
            uid,
        ):
            state = State(rev=row["rev"], **json.loads(row["body"]))
            state.forget(uid)
            self.store(row["id"], state)

    def notify(self, pid, event, exclude=None):
        def send():
            for client, q in list(self.rooms.get(pid, {}).items()):
                if client != exclude and not q.full():
                    q.put_nowait(event)

        if getattr(self, "loop", None) and not self.loop.is_closed():
            self.loop.call_soon_threadsafe(send)

    def routes(self):
        router, sql = self.router, self.sql

        def principal(x_workspace: str = Header(""), authorization: str = Header("")):
            return self.identity(x_workspace, authorization)

        def owner(user=Depends(principal), x_project: str = Header("")):
            if x_project:
                self.project(x_project, user)
                return "p:" + x_project
            return user

        self.owner = owner
        self.principal = principal

        def session(uid):
            token = secrets.token_urlsafe(36)
            sql(
                "insert into sessions values(?,?,?)",
                digest(token),
                uid,
                time.time() + 86400 * 14,
            )
            return {"token": token}

        def account(body):
            if cloud() or os.getenv("SERVER") != "1":
                raise HTTPException(403, "Используйте настроенный способ входа")
            email = body.email.strip().lower()
            if not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", email):
                raise ValueError("Введите адрес электронной почты")
            return email

        @router.post("/register")
        def register(body: Credentials):
            email = account(body)
            uid, salt = uuid4().hex, secrets.token_hex(16)
            try:
                sql(
                    "insert into accounts values(?,?,?,?,?)",
                    uid,
                    body.name.strip() or email.split("@")[0],
                    email,
                    salt,
                    password(body.password, salt),
                )
            except sqlite3.IntegrityError:
                raise ValueError("Адрес уже зарегистрирован") from None
            personal(uid)
            return session(uid)

        @router.post("/login")
        def login(body: Credentials):
            rows = sql("select * from accounts where email=?", account(body))
            if not rows or not hmac.compare_digest(
                rows[0]["pw"], password(body.password, rows[0]["salt"])
            ):
                raise HTTPException(401, "Неверная почта или пароль")
            return session(rows[0]["id"])

        @router.post("/logout")
        def logout(authorization: str = Header("")):
            sql(
                "delete from sessions where token=?",
                digest(authorization.removeprefix("Bearer ")),
            )
            return {}

        def personal(uid):
            team = digest("personal:" + uid)[:32]
            sql(
                "insert or ignore into teams values(?,?,?,1)",
                team,
                "Personal Team",
                uid,
            )
            sql("insert or ignore into members values(?,?)", team, uid)

        @router.get("/home")
        def home(user=Depends(principal)):
            personal(user)
            teams = sql(
                """select t.*, (select count(*) from members where team=t.id) as count
            from teams t join members m on m.team=t.id where m.uid=? order by t.personal desc,t.rowid""",
                user,
            )
            projects = sql(
                "select p.id,p.team,p.name from projects p join members m on m.team=p.team where m.uid=? order by p.rowid desc",
                user,
            )
            return dict(
                id=user,
                name=sql("select name from accounts where id=?", user)[0]["name"],
                teams=teams,
                projects=projects,
            )

        @router.post("/teams")
        def team(body: Named, user=Depends(principal)):
            tid = uuid4().hex
            sql("insert into teams values(?,?,?,0)", tid, body.name, user)
            sql("insert into members values(?,?)", tid, user)
            return {"id": tid}

        @router.post("/teams/{tid}/invite")
        def invite(tid: str, user=Depends(principal)):
            if not sql(
                "select 1 from teams where id=? and creator=? and personal=0", tid, user
            ):
                raise HTTPException(
                    403, "Только владелец общей команды может приглашать"
                )
            code = secrets.token_urlsafe(24)
            sql(
                "insert into invites values(?,?,?)",
                digest(code),
                tid,
                time.time() + 86400,
            )
            return {"code": code}

        @router.post("/join")
        def join(body: Join, user=Depends(principal)):
            with self.lock:
                rows = sql(
                    "select team from invites where code=? and expires>?",
                    digest(body.code),
                    time.time(),
                )
                if not rows:
                    raise ValueError("Приглашение недействительно или истекло")
                tid = rows[0]["team"]
                if not sql("select 1 from members where team=? and uid=?", tid, user):
                    sql("insert into members values(?,?)", tid, user)
                    sql("delete from invites where code=?", digest(body.code))
            return {"id": tid}

        @router.post("/projects")
        def create(body: Project, user=Depends(principal)):
            if not sql("select 1 from members where team=? and uid=?", body.team, user):
                raise HTTPException(403, "Нет доступа к команде")
            pid = uuid4().hex
            sql("insert into projects values(?,?,?,0,'{}')", pid, body.team, body.name)
            return {"id": pid}

        @router.get("/projects/{pid}")
        def read(pid: str, user=Depends(principal)):
            return self.read(pid, user)

        @router.put("/projects/{pid}")
        def save(pid: str, state: State, user=Depends(principal)):
            with self.lock:
                row = self.project(pid, user)
                if row["rev"] != state.rev:
                    raise HTTPException(409, "Схема изменилась")
                state.check(
                    {
                        r["id"]: r
                        for r in sql(
                            "select id,blocks from files where owner=?", "p:" + pid
                        )
                    }
                )
                return self.store(pid, state)

        @router.get("/docs/{uid}")
        def metadata(uid: str, user=Depends(owner)):
            rows = sql(
                "select f.id,f.name,m.blocks from files f join metadata m on m.id=f.id where f.id=? and f.owner=?",
                uid,
                user,
            )
            if not rows:
                raise HTTPException(404, "Документ недоступен")
            return {**rows[0], "blocks": json.loads(rows[0]["blocks"])}

        @router.post("/projects/{pid}/channel")
        def grant(pid: str, user=Depends(principal)):
            self.project(pid, user)
            key = os.getenv("SUPABASE_SECRET_KEY", "")
            if not cloud() or not key:
                return {"enabled": False}
            headers = {"apikey": key, "Prefer": "resolution=ignore-duplicates"}
            if not key.startswith("sb_secret_"):
                headers["Authorization"] = "Bearer " + key
            try:
                r = httpx.post(
                    cloud() + "/rest/v1/docproc_channels",
                    headers=headers,
                    json={"project": pid, "member": user},
                    timeout=6,
                )
                return {"enabled": r.is_success}
            except httpx.HTTPError:
                return {"enabled": False}

        @router.websocket("/live/{pid}")
        async def live(ws: WebSocket, pid: str):
            if ws.headers.get("origin", "").split("://")[-1] != ws.headers.get("host"):
                await ws.close(code=1008)
                return
            await ws.accept()
            try:
                auth = await asyncio.wait_for(ws.receive_json(), 10)
                uid = await asyncio.to_thread(
                    self.identity,
                    auth.get("workspace", ""),
                    auth.get("authorization", ""),
                )
                await asyncio.to_thread(self.project, pid, uid)
            except (
                HTTPException,
                ValueError,
                TypeError,
                AttributeError,
                TimeoutError,
                WebSocketDisconnect,
            ):
                await ws.close(code=1008)
                return
            cid = uuid4().hex
            q = asyncio.Queue(128)
            self.rooms.setdefault(pid, {})[cid] = q

            async def writer():
                while True:
                    await ws.send_json(await q.get())

            task = asyncio.create_task(writer())
            try:
                q.put_nowait({"hello": cid})
                while True:
                    raw = await ws.receive_text()
                    if len(raw) > 4096:
                        break
                    data = json.loads(raw)
                    if isinstance(data, dict):
                        self.notify(
                            pid, {"presence": data, "client": cid, "user": uid}, cid
                        )
            except (WebSocketDisconnect, ValueError):
                pass
            finally:
                task.cancel()
                self.rooms[pid].pop(cid, None)
                if not self.rooms[pid]:
                    self.rooms.pop(pid)
                self.notify(pid, {"left": cid})

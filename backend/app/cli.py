"""Launcher for desktop and Linux. A desktop session may receive a key once via stdin."""

import argparse
from contextlib import ExitStack
import getpass
from ipaddress import IPv4Address, IPv4Interface
import os
import secrets
import socket
import subprocess
import sys
import threading
import time
import webbrowser
import uvicorn
from starlette.responses import JSONResponse


def restrict_network(app, network):
    async def local_app(scope, receive, send):
        if scope["type"] in ("http", "websocket"):
            ip = IPv4Address(scope["client"][0])
            if not ip.is_loopback and ip not in network:
                if scope["type"] == "websocket":
                    await send({"type": "websocket.close", "code": 1008})
                else:
                    await JSONResponse(
                        {"detail": "Доступ только из локальной сети"}, 403
                    )(scope, receive, send)
                return
        await app(scope, receive, send)

    return local_app


def serve():
    cli = argparse.ArgumentParser(description="Связка — конструктор документов")
    cli.add_argument("--host", default=os.getenv("HOST", "127.0.0.1"))
    cli.add_argument("--port", default=int(os.getenv("PORT", "8731")), type=int)
    mode = cli.add_mutually_exclusive_group()
    mode.add_argument("--server", action="store_true", help="Командный режим со входом")
    mode.add_argument("--local", action="store_true", help="Личный режим без входа")
    cli.add_argument(
        "--api-only", action="store_true", help="Запустить только HTTP API и WebSocket"
    )
    cli.add_argument(
        "--lan",
        type=IPv4Interface,
        help="Адрес и маска локальной сети, например 192.168.1.5/24",
    )
    cli.add_argument("--no-browser", action="store_true")
    cli.add_argument("--demo", action="store_true", help="Открыть учебный проект")
    cli.add_argument(
        "--session-key",
        action="store_true",
        help="Однократно запросить скрытый ключ для локального запуска",
    )
    args = cli.parse_args()
    if args.local and args.lan:
        cli.error("--local несовместим с --lan")
    if args.lan:
        if (
            not args.lan.network.is_private
            or args.lan.ip.is_loopback
            or args.lan.ip.is_unspecified
        ):
            cli.error("Укажите частный адрес локальной сети с маской")
        args.host = "127.0.0.1"
        args.server = True
    remote = args.host not in ("localhost", "127.0.0.1", "::1")
    if args.local:
        # Docker needs the container interface even for a loopback-only host port.
        if remote and os.getenv("DOCPROC_CONTAINER") != "1":
            cli.error("Для локального режима укажите адрес 127.0.0.1")
        os.environ["SERVER"] = "0"
    elif args.server or remote:
        os.environ["SERVER"] = "1"
    if args.api_only:
        os.environ["API_ONLY"] = "1"
    if os.getenv("API_ONLY") == "1":
        args.no_browser = True
    if args.session_key and (args.no_browser or os.getenv("SERVER") == "1"):
        cli.error("Для --session-key требуется локальный браузер")
    from .main import app

    if args.local:
        from starlette.middleware.trustedhost import TrustedHostMiddleware

        app.add_middleware(
            TrustedHostMiddleware, allowed_hosts=["localhost", "127.0.0.1"]
        )

    link = f"http://{args.host}:{args.port}"
    print("Связка " + link, flush=True)
    if args.demo:
        link += "/?demo=1"
    if args.session_key:
        secret = [getpass.getpass("Ключ службы ИИ — ")]
        nonce = secrets.token_urlsafe(36)
        deadline = time.monotonic() + 90
        link += "#connect=" + nonce
        clear = threading.Timer(90, secret.clear)
        clear.daemon = True
        clear.start()

        @app.middleware("http")
        async def bootstrap(req, call_next):
            if req.url.path != "/api/connect":
                return await call_next(req)
            if (
                req.method == "POST"
                and req.headers.get("origin") == f"http://127.0.0.1:{args.port}"
                and secrets.compare_digest(
                    req.headers.get("x-setup", "").encode(), nonce.encode()
                )
                and time.monotonic() < deadline
                and secret
            ):
                print("Локальный сеанс готов", flush=True)
                return JSONResponse(
                    {"key": secret.pop()}, headers={"Cache-Control": "no-store"}
                )
            return JSONResponse({}, 403)

    server = uvicorn.Server(
        uvicorn.Config(
            restrict_network(app, args.lan.network) if args.lan else app,
            host=args.host,
            port=args.port,
            access_log=False,
            log_level="warning",
            proxy_headers=not args.lan,
        )
    )
    if not args.no_browser and os.getenv("SERVER") != "1":

        def launch():
            for _ in range(150):
                if server.started:
                    if sys.platform == "darwin":
                        subprocess.run(["/usr/bin/open", link], check=True)
                    else:
                        webbrowser.open(link)
                    return
                time.sleep(0.1)

        threading.Thread(target=launch, daemon=True).start()
    if args.lan:
        with ExitStack() as stack:
            sockets = [
                stack.enter_context(socket.create_server((host, args.port)))
                for host in (args.host, str(args.lan.ip))
            ]
            print(f"Адрес для команды http://{args.lan.ip}:{args.port}", flush=True)
            server.run(sockets=sockets)
    else:
        server.run()


if __name__ == "__main__":
    serve()

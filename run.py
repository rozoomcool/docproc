"""Launcher for desktop and Linux. A desktop session may receive a key once via stdin."""

import argparse
import getpass
import os
import secrets
import subprocess
import sys
import threading
import time
import webbrowser
import uvicorn
from starlette.responses import JSONResponse


def serve():
    cli = argparse.ArgumentParser(description="Связка — конструктор документов")
    cli.add_argument("--host", default=os.getenv("HOST", "127.0.0.1"))
    cli.add_argument("--port", default=int(os.getenv("PORT", "8731")), type=int)
    cli.add_argument("--server", action="store_true")
    cli.add_argument("--no-browser", action="store_true")
    cli.add_argument("--demo", action="store_true", help="Open the sample project")
    cli.add_argument(
        "--session-key",
        action="store_true",
        help="Prompt for a key without echo, once on loopback",
    )
    args = cli.parse_args()
    if args.server or args.host not in ("localhost", "127.0.0.1"):
        os.environ["SERVER"] = "1"
    if args.session_key and (args.no_browser or os.getenv("SERVER") == "1"):
        cli.error("--session-key requires a local browser")
    from app.main import app

    link = f"http://127.0.0.1:{args.port}"
    print("DocFlow " + link, flush=True)
    if args.demo:
        link += "/?demo=1"
    if args.session_key:
        secret = [getpass.getpass()]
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
                print("Local session initialized", flush=True)
                return JSONResponse(
                    {"key": secret.pop()}, headers={"Cache-Control": "no-store"}
                )
            return JSONResponse({}, 403)

    server = uvicorn.Server(
        uvicorn.Config(
            app, host=args.host, port=args.port, access_log=False, log_level="warning"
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
    server.run()


if __name__ == "__main__":
    serve()

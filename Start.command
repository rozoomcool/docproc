#!/bin/bash
set -e
cd "$(dirname "$0")"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
if curl -fsS --noproxy '*' http://127.0.0.1:8731/api/config >/dev/null 2>&1; then
    open http://127.0.0.1:8731
    exit 0
fi
if [ ! -x .venv/bin/python ]; then
    python3 -m venv .venv
fi
if ! .venv/bin/python -c 'import uvicorn,fastapi,httpx,docx,multipart,websockets,nacl.public' 2>/dev/null; then
    .venv/bin/python -m pip install -r requirements.txt
fi
exec .venv/bin/python run.py

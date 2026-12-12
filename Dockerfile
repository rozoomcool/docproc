FROM node:24-bookworm-slim AS web
WORKDIR /web
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci --no-fund --no-audit
COPY frontend/index.html ./
COPY frontend/scripts/build.mjs ./scripts/
COPY frontend/src/ ./src/
COPY frontend/static/ ./static/
RUN npm run build

FROM python:3.13-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 DATA_DIR=/data HOST=0.0.0.0 PORT=8731 DOCPROC_CONTAINER=1
WORKDIR /srv
COPY backend/requirements.txt ./backend/requirements.txt
RUN pip install --no-cache-dir -r backend/requirements.txt \
    && useradd --create-home --uid 1000 docflow \
    && install -d -m 0700 -o docflow -g docflow /data
COPY backend/__init__.py ./backend/
COPY backend/app/ ./backend/app/
COPY --from=web /web/static/ ./frontend/static/
COPY run.py .
RUN chmod -R a+rX /srv
USER docflow
VOLUME /data
EXPOSE 8731
HEALTHCHECK --interval=10s --timeout=4s --start-period=25s --retries=5 \
    CMD ["python", "-c", "import os, urllib.request; urllib.request.urlopen('http://127.0.0.1:' + os.environ['PORT'] + '/api/config', timeout=3).close()"]
ENTRYPOINT ["python", "run.py", "--no-browser"]
CMD ["--server"]

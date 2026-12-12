FROM python:3.13-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 DATA_DIR=/data HOST=0.0.0.0 PORT=8731 SERVER=1
WORKDIR /srv
COPY backend/requirements.txt ./backend/requirements.txt
RUN pip install --no-cache-dir -r backend/requirements.txt && useradd --create-home docflow && mkdir /data && chown docflow /data
COPY backend/__init__.py ./backend/
COPY backend/app/ ./backend/app/
COPY frontend/static/ ./frontend/static/
COPY run.py .
USER docflow
VOLUME /data
EXPOSE 8731
CMD ["python", "run.py", "--server"]

"""Allow starting the backend with python -m app from backend/."""

from .cli import serve

if __name__ == "__main__":
    serve()

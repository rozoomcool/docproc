"""Start the bundled editor, or run the HTTP and WebSocket API on its own."""

from backend.app.cli import serve

if __name__ == "__main__":
    serve()

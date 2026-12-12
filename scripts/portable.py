"""Build the portable Windows x64 release from macOS, Windows or Linux."""

import argparse
import subprocess
import sys
import tempfile
from hashlib import sha256
from pathlib import Path
from urllib.request import urlretrieve
from zipfile import ZIP_DEFLATED, ZipFile

ROOT = Path(__file__).resolve().parents[1]
URL = "https://www.python.org/ftp/python/3.13.17/python-3.13.17-embed-amd64.zip"
SHA = "9e35319bffedab8b36ad44d8f377cb4f1733bcec257a0b6d04d94f01486ddb38"


def build(folder):
    folder.mkdir(exist_ok=True, parents=True)
    embed = folder / "python.zip"
    if not embed.exists():
        urlretrieve(URL, embed)
    if sha256(embed.read_bytes()).hexdigest() != SHA:
        raise ValueError("Invalid Python runtime checksum")
    runtime = folder / "runtime"
    with ZipFile(embed) as archive:
        archive.extractall(runtime)
    (runtime / "python313._pth").write_text(
        "python313.zip\n.\n..\npackages\nimport site\n", encoding="ascii"
    )
    marker = folder / "requirements.sha256"
    version = sha256((ROOT / "backend/requirements.txt").read_bytes()).hexdigest()
    if (
        not marker.exists()
        or marker.read_text() != version
        or not (runtime / "packages" / "websockets").exists()
    ):
        subprocess.run(
            [
                sys.executable,
                "-m",
                "pip",
                "install",
                "--upgrade",
                "--only-binary=:all:",
                "--platform",
                "win_amd64",
                "--python-version",
                "3.13",
                "--implementation",
                "cp",
                "--abi",
                "cp313",
                "--target",
                str(runtime / "packages"),
                "--no-compile",
                "-r",
                str(ROOT / "backend/requirements.txt"),
                "colorama",
            ],
            check=True,
        )
        marker.write_text(version)
    dst = ROOT / "dist" / "DocFlow-Windows-x64.zip"
    dst.parent.mkdir(exist_ok=True)
    with ZipFile(dst, "w", compression=ZIP_DEFLATED) as z:
        for directory in (
            ROOT / "backend/app",
            ROOT / "frontend/static",
            ROOT / "docs/screenshots",
            runtime,
        ):
            base = runtime.parent if directory == runtime else ROOT
            for file in sorted(directory.rglob("*")):
                if file.is_file() and not {"__pycache__", "bin", ".DS_Store"} & set(
                    file.parts
                ):
                    z.write(file, "DocFlow/" + file.relative_to(base).as_posix())
        for name in (
            "run.py",
            "Start.cmd",
            "README.md",
            "backend/__init__.py",
            "backend/supabase/setup.sql",
            "backend/requirements.txt",
            "requirements.txt",
        ):
            z.write(ROOT / name, "DocFlow/" + name)
    with ZipFile(dst) as z:
        assert z.testzip() is None
        for item in [
            "Start.cmd",
            "runtime/python.exe",
            "runtime/packages/lxml/etree.cp313-win_amd64.pyd",
            "runtime/_sqlite3.pyd",
            "runtime/packages/pydantic_core/_pydantic_core.cp313-win_amd64.pyd",
            "backend/app/cli.py",
            "backend/app/main.py",
            "frontend/static/index.html",
            "frontend/static/editor.js",
            "frontend/static/editor.css",
            "runtime/packages/websockets/__init__.py",
            "runtime/packages/nacl/public.py",
            "docs/screenshots/editor.png",
            "backend/app/graph.py",
            "backend/app/workspace.py",
            "backend/app/users.py",
        ]:
            assert "DocFlow/" + item in z.namelist()
    print(dst)


if __name__ == "__main__":
    cli = argparse.ArgumentParser()
    cli.add_argument("--cache", type=Path)
    args = cli.parse_args()
    with tempfile.TemporaryDirectory() as temp:
        build(args.cache or Path(temp))

"""Bootstrap the project-local environment and build the v760 Java bridge.

Run with CPython 3.12. Importing this module or calling bridge_command()
never downloads anything. The official DJL runtime may download its native
libraries when the Java process first runs.
"""

from __future__ import annotations

import argparse
import hashlib
import os
import platform
import re
import shutil
import subprocess
import sys
import tempfile
import urllib.request
import zipfile
from pathlib import Path


ROOT = Path(__file__).resolve().parent
VENV = ROOT / ".venv"
WEIGHTS_DIR = ROOT / "weights"
MODEL = WEIGHTS_DIR / "epsilon-prism-v760"
JAR = WEIGHTS_DIR / "epsilon-prism-1.0-SNAPSHOT-all.jar"
RELEASE = "https://github.com/KoutaChan/Epsilon/releases/download/epsilon-prism-v760/"
JAR_SHA = "d2e67af6946631890db3b088feb48cc5bf85f0ca8d29c1f680cdb6986893a34b"
ZIP_SHA = "d1c269fbbd4153ec4840fe3950cbd62fd14874bbdd263ebd377c7ae38cc48239"
MODEL_SHA = {
    "policy.json": "698c674b7d4f5c5e4a03a938bb7e8b263a13c1748ac2c81659d608bf6f3925c3",
    "m0/model.json": "7160fb445180bd701381413996a01067cf83d57a8dcc92ff944b345fd0f113de",
    "m0/weights.bin": "0b8a5af40a0b0bc3e546f6303293023d82f8258df0b4cf11670e2edfd54f2310",
}
JDK_URL = (
    "https://github.com/adoptium/temurin21-binaries/releases/download/"
    "jdk-21.0.13.1%2B2/OpenJDK21U-jdk_x64_windows_hotspot_21.0.13.1_2.zip"
)
JDK_SHA = "bbebea1469996b276683c9299c227b294f85c847039c82633218186a4ad4fbf2"
EXE = ".exe" if os.name == "nt" else ""


def _valid(file: Path, expected: str) -> bool:
    if not file.is_file():
        return False
    with file.open("rb") as src:
        return hashlib.file_digest(src, "sha256").hexdigest() == expected


def _download(url: str, dest: Path, digest: str) -> None:
    print(f"Downloading {url.rsplit('/', 1)[-1]} …", flush=True)
    with tempfile.TemporaryDirectory(dir=dest.parent) as tmp:
        part = Path(tmp) / "download.part"
        with urllib.request.urlopen(url, timeout=120) as src, part.open("wb") as out:
            shutil.copyfileobj(src, out, 1024 * 1024)
        if not _valid(part, digest):
            raise RuntimeError(f"SHA-256 mismatch: {dest.name}")
        part.replace(dest)


def _model_ok() -> bool:
    return all(_valid(MODEL / name, digest) for name, digest in MODEL_SHA.items())


def _install_model() -> None:
    WEIGHTS_DIR.mkdir(exist_ok=True)
    if not _valid(JAR, JAR_SHA):
        _download(RELEASE + JAR.name, JAR, JAR_SHA)
    if _model_ok():
        return
    with tempfile.TemporaryDirectory(dir=WEIGHTS_DIR) as tmp:
        archive = Path(tmp) / "epsilon-prism-v760.zip"
        _download(RELEASE + archive.name, archive, ZIP_SHA)
        # Both archives are pinned to the exact published SHA-256 before extraction.
        with zipfile.ZipFile(archive) as z:
            z.extractall(tmp)
        for name in [*MODEL_SHA, "README.md", "LICENSE"]:
            dest = MODEL / name
            dest.parent.mkdir(parents=True, exist_ok=True)
            (Path(tmp) / MODEL.name / name).replace(dest)


def _jdk_bin() -> Path | None:
    """Find a compiler and its matching JVM, skipping JRE-only installations."""
    homes = [os.getenv("PRISM_JAVA_HOME"), VENV / "jdk", os.getenv("JAVA_HOME")]
    bins = [Path(home).expanduser().resolve() / "bin" for home in homes if home]
    if compiler := shutil.which("javac"):
        bins.append(Path(compiler).resolve().parent)
    for folder in bins:
        javac = folder / f"javac{EXE}"
        if not (javac.is_file() and (folder / f"java{EXE}").is_file()):
            continue
        version = subprocess.run(
            [str(javac), "-version"], capture_output=True, text=True, errors="replace"
        )
        match = re.search(r"javac\s+(\d+)", version.stdout + version.stderr)
        if match and int(match[1]) >= 21:
            return folder
    return None


def _install_jdk() -> None:
    if _jdk_bin():
        return
    if os.name != "nt" or platform.machine().lower() not in {"amd64", "x86_64"}:
        raise RuntimeError("Install JDK 21 and set PRISM_JAVA_HOME to its directory.")
    target = VENV / "jdk"
    if target.exists():
        raise RuntimeError(f"Invalid JDK in {target}. Set PRISM_JAVA_HOME to a working JDK 21.")
    VENV.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=VENV) as tmp:
        archive = Path(tmp) / "jdk.zip"
        _download(JDK_URL, archive, JDK_SHA)
        with zipfile.ZipFile(archive) as z:
            z.extractall(tmp)
        (javac,) = Path(tmp).glob("*/bin/javac.exe")
        javac.parent.parent.rename(target)


def bridge_command() -> list[str]:
    """Verify model files, compile changed Java sources, return a shell-free argv."""
    if not _valid(JAR, JAR_SHA) or not _model_ok():
        raise RuntimeError("Prism v760 files missing or corrupted. Run setup_prism.py.")
    jdk = _jdk_bin()
    if not jdk:
        raise RuntimeError("JDK 21 missing. Run setup_prism.py or set PRISM_JAVA_HOME.")
    sources = sorted((ROOT / "prism").rglob("*.java"))
    if not sources:
        raise RuntimeError("Missing prism/PrismBridge.java")
    build = hashlib.sha256(JAR_SHA.encode())
    for src in sources:
        build.update(src.relative_to(ROOT).as_posix().encode())
        build.update(src.read_bytes())
    classes = ROOT / ".prism" / build.hexdigest()[:16]
    if not (classes / "PrismBridge.class").is_file():
        classes.mkdir(parents=True, exist_ok=True)
        subprocess.run([
            str(jdk / f"javac{EXE}"), "-encoding", "UTF-8", "--release", "21",
            "-proc:none", "-cp", str(JAR), "-d", str(classes), *map(str, sources)
        ], check=True)
    return [
        str(jdk / f"java{EXE}"), "-Dfile.encoding=UTF-8", "-cp",
        os.pathsep.join([str(classes), str(JAR)]), "PrismBridge", str(MODEL),
    ]


def _install_python() -> None:
    if sys.version_info[:2] != (3, 12) or sys.maxsize <= 2**32 or sys.implementation.name != "cpython":
        raise RuntimeError("Install 64-bit CPython 3.12 and run setup_prism.py with it.")
    python = VENV / ("Scripts/python.exe" if os.name == "nt" else "bin/python")
    if not python.is_file():
        subprocess.run([sys.executable, "-m", "venv", str(VENV)], check=True)
    subprocess.run([
        str(python), "-m", "pip", "install", "--only-binary=:all:",
        "-r", str(ROOT / "requirements.txt"),
    ], check=True)
    subprocess.run([str(python), "-m", "pip", "check"], check=True)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--runtime-only", action="store_true", help="Skip Python dependency setup")
    args = parser.parse_args()
    if not args.runtime_only:
        _install_python()
    _install_model()
    _install_jdk()
    command = bridge_command()
    print("Verified Epsilon-Prism v760 and compiled PrismBridge.")
    print(f"Java: {command[0]}")


if __name__ == "__main__":
    try:
        main()
    except (OSError, RuntimeError, subprocess.CalledProcessError, zipfile.BadZipFile) as exc:
        sys.exit(f"Setup failed: {exc}")

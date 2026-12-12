"""Single local, persistent JVM for the official Epsilon-Prism v760 policy."""
from __future__ import annotations

import atexit
from collections import deque
import json
import os
from pathlib import Path
from queue import Queue, Empty
import subprocess
import sys
import threading

from setup_prism import WEIGHTS_DIR, bridge_command


def _runtime_env():
    env = os.environ.copy()
    env.setdefault("DJL_CACHE_DIR", str(WEIGHTS_DIR / ".djl"))
    env.setdefault("OMP_NUM_THREADS", "1")
    env.setdefault("MKL_NUM_THREADS", "1")
    # The Windows release packages the CPU JNI binding. It can also use the
    # matching 2.11 Windows libtorch shipped with the optional cu128 wheel.
    lib = Path(sys.prefix) / "Lib/site-packages/torch/lib"
    if os.name == "nt" and not env.get("PYTORCH_LIBRARY_PATH") and (lib / "torch_cpu.dll").exists():
        version = lib.parent / "version.py"
        if version.exists() and "2.11.0" in version.read_text(encoding="utf-8"):
            env.update(PYTORCH_LIBRARY_PATH=str(lib), PYTORCH_VERSION="2.11.0",
                       PATH=str(lib) + os.pathsep + env["PATH"])
    env.setdefault("PYTORCH_FLAVOR", "cpu")
    return env


class PrismWorker:
    """Serialize requests from FastAPI and the puzzle queue. No socket or hosted API."""
    def __init__(self, device="cpu"):
        self.lock = threading.Lock()
        self.replies = Queue()
        self.logs = deque(maxlen=14)
        self.proc = subprocess.Popen(
            bridge_command() + [device], cwd=WEIGHTS_DIR, env=_runtime_env(),
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
            encoding="utf-8", errors="replace", bufsize=1,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        threading.Thread(target=self._read, name="prism-output", daemon=True).start()
        try:
            hello = self._receive(480)
            if not hello.get("ready") or hello.get("version") != 760:
                raise RuntimeError(f"Invalid Prism startup: {hello}")
            self.device = hello["device"]
        except BaseException:
            self.close()
            raise
        atexit.register(self.close)

    def _read(self):
        try:
            for line in self.proc.stdout:
                if line.startswith("PRISM:"):
                    self.replies.put(line[6:])
                else:
                    self.logs.append(line.rstrip()[:500])
        finally:
            self.replies.put(None)

    def _receive(self, timeout):
        try:
            line = self.replies.get(timeout=timeout)
        except Empty as error:
            # Never let a late reply get matched to another seat.
            self.close()
            raise TimeoutError("Prism timed out. " + "\n".join(self.logs)) from error
        if line is None:
            raise RuntimeError("Prism stopped. " + "\n".join(self.logs))
        return json.loads(line)

    def predict(self, rows):
        if not rows:
            return []
        payload = json.dumps(rows, separators=(",", ":"), ensure_ascii=False)
        with self.lock:
            if self.proc.poll() is not None:
                raise RuntimeError("Prism exited. " + "\n".join(self.logs))
            self.proc.stdin.write(payload + "\n")
            self.proc.stdin.flush()
            result = self._receive(120)
        if not isinstance(result, list) or len(result) != len(rows):
            raise RuntimeError(f"Invalid Prism batch: {str(result)[:250]}")
        for out in result:
            if not out.get("actions"):
                raise RuntimeError("Prism: " + out.get("error", "empty action list"))
        return [out["actions"] for out in result]

    def close(self):
        if self.proc.poll() is None:
            try:
                self.proc.stdin.close()
                self.proc.wait(timeout=3)
            except (BrokenPipeError, OSError, subprocess.TimeoutExpired):
                self.proc.kill()
                self.proc.wait()
        self.proc.stdout.close()

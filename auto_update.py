"""Safe auto-updater invoked by 启动魂天道场.bat before server.py starts."""

import pathlib
import subprocess
import time

_STAMP_PATH = pathlib.Path(".git") / ".last_auto_update"
_CHECK_INTERVAL_SEC = 600  # Skip remote check if already checked within 10 minutes


def _run(args, timeout=3):
    return subprocess.run(args, capture_output=True, text=True, timeout=timeout)


def _touch_stamp():
    try:
        _STAMP_PATH.write_text(str(time.time()), encoding="utf-8")
    except Exception:
        pass


def main():
    try:
        if _STAMP_PATH.exists():
            last_ts = float(_STAMP_PATH.read_text(encoding="utf-8").strip() or "0")
            if (time.time() - last_ts) < _CHECK_INTERVAL_SEC:
                return
    except Exception:
        pass

    try:
        remote = _run(["git", "remote", "get-url", "origin"]).stdout.strip().removesuffix(".git")
        branch = _run(["git", "branch", "--show-current"]).stdout.strip()
        tracking = _run(["git", "rev-parse", "--abbrev-ref", "@{upstream}"]).stdout.strip()
        if (remote != "https://github.com/austinzheguo/konten-dojo-prism"
                or branch != "main" or tracking != "origin/main"):
            return
        print("正在检查 Prism 版更新...", flush=True)
        dirty = _run(["git", "status", "--porcelain", "-uno"], timeout=2).stdout.strip()
        if dirty:
            print("[更新] 本地有未提交修改，跳过自动更新", flush=True)
            _touch_stamp()
            return

        fetched = _run(["git", "fetch", "--no-tags", "origin", "main"], timeout=5)
        _touch_stamp()
        if fetched.returncode:
            print("[更新] 无法检查更新，继续使用本地版本", flush=True)
            return
        changed = _run(["git", "diff", "--quiet", "HEAD", "FETCH_HEAD", "--",
                        "setup_prism.py", "requirements.txt"])
        if changed.returncode:
            print("[更新] 安装依赖有变动。关闭道场后可运行 git pull --ff-only 并双击 install_prism.bat 更新。", flush=True)
            return
        old = _run(["git", "rev-parse", "--short", "HEAD"]).stdout.strip()
        result = _run(["git", "merge", "--ff-only", "FETCH_HEAD"], timeout=5)
        if result.returncode:
            print("[更新] 本地分支无法快进，继续使用本地版本", flush=True)
            return
        new = _run(["git", "rev-parse", "--short", "HEAD"]).stdout.strip()
        if new and new != old:
            print(f"[更新] 已更新 Prism 版 ({old} -> {new})", flush=True)
        else:
            print("[更新] 当前已是最新版本", flush=True)
    except Exception:
        _touch_stamp()
        print("[更新] 跳过自动更新（超时或环境不支持）", flush=True)


if __name__ == "__main__":
    main()

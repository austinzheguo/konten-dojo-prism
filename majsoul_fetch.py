"""Single, user-initiated Mahjong Soul replay imports via Paipu Studio's desktop API."""
from __future__ import annotations

import json
import re
import time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass
from http.client import HTTPException as HTTPError

SERVICE = "https://ninklang.tech/api/v1"
GAME_HOSTS = {
    "game.maj-soul.com", "game.maj-soul.net",
    "game.mahjongsoul.com", "mahjongsoul.game.yo-star.com",
}
GAME_ID = re.compile(
    r"(?P<uuid>(?:[0-9]{6}-)?[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})"
    r"(?:_(?:a|s)?[0-9]{1,16})?(?:_[0-3])?", re.I | re.ASCII,
)


@dataclass(frozen=True)
class Share:
    uuid: str
    url: str


class FetchError(Exception):
    def __init__(self, message: str, status: int = 502):
        super().__init__(message)
        self.status = status


def parse_share(raw: str) -> Share:
    """Strip common share prefixes, quotes and escapes. Never fetch the pasted URL."""
    invalid = FetchError("请粘贴有效的雀魂官方牌谱链接，或包含「雀魂牌谱」的完整分享文字。", 400)
    if len(raw) > 4096:
        raise invalid
    text = raw.strip(" \n\t\r“”‘’「」『』\"'<>。")
    text = re.sub(r"^雀魂牌[譜谱]\s*[:：]\s*", "", text, flags=re.I)
    text = text.strip(" \n\t\r“”‘’「」『』\"'<>。").replace("\\:", ":").replace("\\/", "/")
    if any(c.isspace() or ord(c) < 32 for c in text) or "\\" in text:
        raise invalid
    if "://" not in text:
        text = "https://" + text
    try:
        url = urllib.parse.urlsplit(text)
        values = urllib.parse.parse_qs(url.query, keep_blank_values=True).get("paipu", [])
    except ValueError:
        raise invalid from None
    if (url.scheme not in {"https", "http"} or url.netloc.lower() not in GAME_HOSTS
            or url.path not in {"", "/", "/1/", "/1", "/index.html", "/1/index.html"}
            or len(values) != 1):
        raise invalid
    match = GAME_ID.fullmatch(values[0])
    if not match:
        raise invalid
    host = url.netloc.lower()
    base = "/1/" if host in {"game.maj-soul.com", "game.maj-soul.net"} else "/"
    return Share(match["uuid"].lower(), f"https://{host}{base}?paipu={values[0]}")


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def _failure(data, status=None):
    error = data.get("error") if isinstance(data, dict) else None
    code = str(error.get("code", "")) if isinstance(error, dict) else ""
    if status == 429 or re.search(r"LIMIT|QUOTA|BUSY|THROTTLE", code):
        return FetchError("牌谱工房当前限流或额度已用完，请稍后再试，或使用网页回放。", 429)
    if "540" in str(error):
        return FetchError("雀魂暂时限制了这份牌谱的读取（540）。请勿连续重试，可改用检讨报告或网页回放。")
    if status in (400, 422) or re.search("UNSUPPORTED|INVALID", code):
        return FetchError("请检查链接。免登录取谱只支持标准四麻东风战和半庄。", 400)
    if status == 404 or re.search("NOT_FOUND|EXPIRED", code):
        return FetchError("没有找到这份牌谱或任务已过期，请检查链接。", 404)
    hint = f"（{code}）" if re.fullmatch(r"[A-Z0-9_]{2,48}", code) else ""
    return FetchError(f"牌谱工房暂时无法获取本局{hint}，可稍后重试或使用网页回放。")


def _request(path, deadline, *, share_url=None, token=None, result=False):
    remaining = deadline - time.monotonic()
    if remaining <= 0:
        raise FetchError("等待取谱超时，请稍后再试或使用网页回放。", 504)
    headers = {"Accept": "application/json", "User-Agent": "Konten-Dojo-Prism/4.1.0"}
    body = None
    if share_url:
        body = json.dumps({"share_url": share_url}).encode()
        headers["Content-Type"] = "application/json"
    if token:
        headers["Authorization"] = "Request " + token
    request = urllib.request.Request(SERVICE + path, data=body, headers=headers)
    limit = (8 if result else 1) * 1024 * 1024
    try:
        with urllib.request.build_opener(_NoRedirect).open(request, timeout=min(20, remaining)) as response:
            raw = response.read(limit + 1)
            if len(raw) > limit:
                raise FetchError("牌谱工房返回的数据过大，已停止导入。")
        data = json.loads(raw)
        if not isinstance(data, dict):
            raise ValueError
        return data
    except urllib.error.HTTPError as exc:
        with exc:
            try:
                payload = json.loads(exc.read(4096))
            except (OSError, ValueError, RecursionError, HTTPError):
                payload = {}
        raise _failure(payload, exc.code) from None
    except (OSError, HTTPError):
        raise FetchError("无法连接牌谱工房，请检查网络，或使用网页回放。") from None
    except (ValueError, RecursionError):
        raise FetchError("牌谱工房返回格式异常，已停止导入。") from None


def fetch_record(share: Share) -> dict:
    """One submission. A request-scoped credential is used only on the fixed HTTPS origin."""
    deadline = time.monotonic() + 150
    state = _request("/desktop/requests", deadline, share_url=share.url)
    if state.get("status") in {"failed", "expired"} or state.get("error"):
        raise _failure(state)
    key = state.get("request_id")
    token = state.get("request_token")
    if not (isinstance(key, str) and re.fullmatch(r"[a-zA-Z0-9_-]{1,256}", key)
            and isinstance(token, str) and re.fullmatch(r"rq_[!-~]{17,253}", token)):
        raise FetchError("牌谱工房未能建立取谱任务，请稍后再试。")
    path = "/requests/" + key
    while state.get("status") != "ready":
        if state.get("status") not in ("queued", "fetching", "retry_wait", "converting"):
            raise _failure(state)
        delay = state.get("poll_after_ms")
        delay = max(1000, delay) if type(delay) is int else 1500
        if delay > (deadline - time.monotonic()) * 1000:
            raise FetchError("取谱仍在排队，请稍后再试。", 504)
        time.sleep(delay / 1000)
        state = _request(path, deadline, token=token)
    return _request(path + "/result", deadline, token=token, result=True)

"""
Unified local replay library manager (`replays/{majsoul,puzzles,plays}/` + `replays/index.json`).

Pure-ASCII directory layout with chronological human-readable filenames and a lightweight
JSON index so the right-sidebar Paipu Library opens in 0ms even with dozens of Majsoul replays.
"""
from __future__ import annotations

import gzip
import json
import math
import os
import re
import tempfile
import threading
import time
import uuid
from contextlib import contextmanager
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from prism_scoring import REPORT_FIELDS

BASE_DIR = Path(__file__).resolve().parent
REPLAYS_DIR = BASE_DIR / "replays"
SUBDIRS = {
    "majsoul": REPLAYS_DIR / "majsoul",
    "puzzle": REPLAYS_DIR / "puzzles",
    "play": REPLAYS_DIR / "plays",
}
INDEX_PATH = REPLAYS_DIR / "index.json"

_lock = threading.Lock()


@contextmanager
def file_lock(path: Path):
    """Serialize local processes on a stable file while replacing a JSON file."""
    with path.with_suffix(".lock").open("a+b") as lock:
        if os.name == "nt":
            import msvcrt
            lock.seek(0)
            msvcrt.locking(lock.fileno(), msvcrt.LK_LOCK, 1)
        else:
            import fcntl
            fcntl.flock(lock, fcntl.LOCK_EX)
        yield


@contextmanager
def _locked_index():
    with _lock:
        _ensure_dirs()
        with file_lock(INDEX_PATH):
            yield


def _ensure_dirs():
    REPLAYS_DIR.mkdir(parents=True, exist_ok=True)
    for d in SUBDIRS.values():
        d.mkdir(parents=True, exist_ok=True)


def _safe_name(s: str, max_len: int = 24) -> str:
    s = re.sub(r'[\\/:*?"<>|\s]+', "_", str(s or "").strip())
    s = s.strip("_")
    return s[:max_len] if s else "item"


def _unique_fields(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError("牌谱索引包含重复字段")
    return result


def _finite_number(text):
    number = float(text)
    if not math.isfinite(number):
        raise ValueError("牌谱索引包含无效数值")
    return number


def _load_index_unlocked() -> List[dict]:
    # Only a missing index denotes an empty library. A malformed or temporarily
    # unreadable index must never be overwritten by the next import.
    try:
        data = json.loads(INDEX_PATH.read_text(encoding="utf-8-sig"), object_pairs_hook=_unique_fields,
                          parse_float=_finite_number, parse_constant=_finite_number)
    except FileNotFoundError:
        return []
    except (ValueError, RecursionError) as exc:
        raise ValueError("牌谱索引无法解析，已保留原文件。请检查 replays/index.json。") from exc
    if not isinstance(data, list):
        raise ValueError("牌谱索引格式不正确，已保留原文件。")
    seen = set()
    for row in data:
        if (not isinstance(row, dict) or not isinstance(row.get("id"), str)
                or not row["id"] or row["id"] in seen or not isinstance(row.get("rel_path"), str)
                or not row["rel_path"] or Path(row["rel_path"]).anchor or ".." in Path(row["rel_path"]).parts):
            raise ValueError("牌谱索引含无效或重复的条目，已保留原文件。")
        seen.add(row["id"])
    return data


def _save_index_unlocked(entries: List[dict]):
    _ensure_dirs()
    tmp = tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=INDEX_PATH.parent,
                                      prefix="index-", suffix=".tmp", delete=False)
    try:
        with tmp:
            json.dump(entries, tmp, ensure_ascii=False, indent=2, allow_nan=False)
            tmp.flush()
            os.fsync(tmp.fileno())
        os.replace(tmp.name, INDEX_PATH)
    except Exception:
        Path(tmp.name).unlink(missing_ok=True)
        raise


def _remove_unused(rel_path, entries):
    # Some legacy snapshots shared a same-second filename.
    path = REPLAYS_DIR / rel_path
    if not any(REPLAYS_DIR / e["rel_path"] == path for e in entries):
        try:
            path.unlink(missing_ok=True)
        except OSError:
            pass


def _publish_unlocked(entries, entry, raw):
    """Write to an unused path, then atomically publish the new index."""
    base = Path(entry["rel_path"])
    name = base
    reserved = {Path(e["rel_path"]) for e in entries}
    while True:
        if name not in reserved:
            try:
                stream = (REPLAYS_DIR / name).open("xb")
                break
            except FileExistsError:
                pass
        name = base.with_name(f"{base.stem}_{uuid.uuid4().hex[:8]}{base.suffix}")
    try:
        with stream:
            stream.write(raw)
            stream.flush()
            os.fsync(stream.fileno())
        entry.update(rel_path=name.as_posix(), filename=name.name)
        _save_index_unlocked([entry, *entries])
    except Exception:
        _remove_unused(name, entries)
        raise


def _replay_origin(review, fallback):
    """Preserve where the log came from independently of the engine it uses."""
    source = {
        "天凤": "tenhou", "tenhou": "tenhou",
        "雀魂": "majsoul", "majsoul": "majsoul", "mjsoul": "majsoul",
        "道场": "dojo", "dojo": "dojo",
    }.get(review.get("source"), fallback.get("source", "majsoul"))
    fields = {"source": source}
    for field in ("ruleset", "game_mode"):
        value = review.get(field) or fallback.get(field)
        if value:
            fields[field] = value
    return fields


def _compact_seats(seats):
    # Extract compact per-seat bad_moves summary for instant right-sidebar accordion!
    compact_seats = []
    for s in seats:
        bads_flat = []
        for rd in s.get("rounds") or []:
            for b in rd.get("bad_moves") or []:
                if isinstance(b.get("ev_idx"), int):
                    bads_flat.append({
                        "round_idx": b.get("round_idx", rd.get("idx", 0)),
                        "ev_idx": b["ev_idx"],
                        "label": rd.get("label", ""),
                        "turn": b.get("turn", 0),
                        "actual": b.get("actual_label") or "",
                        "best": b.get("best_label") or "",
                        "q_loss": b.get("q_loss"),
                        "actual_idx": b.get("actual_idx"),
                        "kind": "pass" if b.get("actual_idx") == 45 else b.get("kind"),
                        **{key: b[key] for key in ("topic", "avoid_four") if key in b},
                        **({"actual_tsumogiri": b["actual_tsumogiri"]} if "actual_tsumogiri" in b else {}),
                    })
        compact_seats.append({
            "seat": int(s.get("seat", 0)),
            "name": str(s.get("name") or ""),
            "rank": int(s.get("rank", 1)),
            "score": int(s.get("score", 25000)),
            "overall_play": s.get("overall_play"),
            **{key: s[key] for key in REPORT_FIELDS if key in s},
            "overall_luck": s.get("overall_luck"),
            **({"by_kind": s["by_kind"]} if s.get("by_kind") else {}),
            **({"by_topic": s["by_topic"]} if "by_topic" in s else {}),
            "bad_count": len(bads_flat),
            "bads": bads_flat,
        })
    return compact_seats


def update_analysis(original: dict, review_res: dict) -> dict:
    """Commit scores atomically without renaming, replacing or exporting a replay."""
    seats = _compact_seats(review_res["seats"])
    pov = next(s for s in seats if s["seat"] == original["pov_seat"])
    with _locked_index():
        entries = _load_index_unlocked()
        entry = next((e for e in entries if e["id"] == original["id"]), None)
        if entry != original:
            raise ValueError("牌谱在评分期间已变更，请刷新后重试")
        entry.update(**_replay_origin(review_res, original),
                     seats=seats, model_tag=review_res["model_tag"],
                     score_version=review_res.get("score_version"),
                     ledger_version=review_res.get("ledger_version"),
                     rank=pov["rank"], score=pov["score"], pov_name=pov["name"],
                     room=review_res.get("room") or original.get("room"),
                     overall_play=pov["overall_play"], bad_count=pov["bad_count"])
        if "seat_detected" in review_res:
            entry["seat_detected"] = (review_res["seat_detected"] is True
                                      and review_res.get("pov_seat") == original["pov_seat"])
        _save_index_unlocked(entries)
        return entry


def associate_report(entry_id: str, game_id: str) -> dict:
    """Associate one ID-less local report without changing the replay or its scores."""
    with _locked_index():
        entries = _load_index_unlocked()
        target = next((e for e in entries if e["id"] == entry_id), None)
        if not target or not target.get("converted") or target.get("category") != "majsoul":
            raise ValueError("未找到可关联的报告。")
        key = target.get("report_key") or target.get("ms_uuid") or ""
        if not re.fullmatch(r"review-[0-9a-f]{64}", key):
            raise ValueError("该牌谱已有来源编号，无需关联。")
        if any(e is not target and e.get("ms_uuid") == game_id for e in entries):
            raise ValueError("此对局已在牌谱库，未修改任何记录。")
        target["report_key"] = key
        target["ms_uuid"] = game_id
        _save_index_unlocked(entries)
        return target


def archive_majsoul(raw_bytes: bytes, review_res: dict, source_uuid: str = "", source: str = "majsoul") -> dict:
    """Auto-archive a reviewed Majsoul or Tenhou replay into `replays/majsoul/` (deduplicated by uuid)."""
    _ensure_dirs()
    decoded = gzip.decompress(raw_bytes) if raw_bytes.startswith(b"\x1f\x8b") else raw_bytes
    decoded = decoded.removeprefix(b"\xef\xbb\xbf")
    is_xml = decoded.lstrip()[:1] == b"<"
    try:
        parsed = {} if is_xml else json.loads(decoded)
    except Exception:
        parsed = {}
    ms_uuid = str(source_uuid or parsed.get("uuid") or "").strip()
    short_id = _safe_name(ms_uuid.split("-")[-1] if ms_uuid else uuid.uuid4().hex[:6], 8)

    pov_seat = int(review_res.get("pov_seat", 0))
    seats = review_res.get("seats") or []
    pov_data = next((s for s in seats if int(s.get("seat", -1)) == pov_seat), seats[0] if seats else {})

    # Older callers supplied only a room label or uploaded raw XML.
    if is_xml or (source == "majsoul" and str(review_res.get("room") or "").startswith("天凤")):
        source = "tenhou"
    origin = _replay_origin(review_res, {"source": source})
    room = str(review_res.get("room") or {
        "tenhou": "天凤", "dojo": "道场",
    }.get(origin["source"], "雀魂")).strip()
    rank = int(pov_data.get("rank", 1))
    play_sc = pov_data.get("overall_play")
    ts = datetime.now().strftime("%Y%m%d_%H%M%S")
    ext = ".mjlog" if is_xml else ".json"
    fname = f"{ts}_{_safe_name(room, 10)}_{rank}位_操作{play_sc if play_sc is not None else '无'}_{short_id}{ext}"
    rel_path = f"majsoul/{fname}"

    entry_id = f"ms_{short_id}_{uuid.uuid4().hex[:6]}"
    with _locked_index():
        entries = _load_index_unlocked()
        replaced = []
        report_key = None
        # Deduplicate by Majsoul uuid if present
        if ms_uuid:
            for old in list(entries):
                if old.get("category") != "majsoul":
                    continue
                if old.get("report_key") == ms_uuid and (REPLAYS_DIR / old["rel_path"]).is_file():
                    return old
                if old.get("ms_uuid") == ms_uuid:
                    # An online conversion never replaces an existing native log
                    # (including a userscript upload that raced with this download).
                    if parsed.get("dojo_majsoul") and (REPLAYS_DIR / old["rel_path"]).is_file():
                        return old
                    # A manually linked ID-less report should still deduplicate
                    # after a native log replaces it under the game UUID.
                    old_key = old.get("report_key")
                    if isinstance(old_key, str) and re.fullmatch(r"review-[0-9a-f]{64}", old_key):
                        report_key = old_key
                    replaced.append(old["rel_path"])
                    entry_id = old["id"]
                    entries.remove(old)

        entry = {
            "id": entry_id,
            "category": "majsoul",
            **origin,
            "ms_uuid": ms_uuid,
            "filename": fname,
            "rel_path": rel_path,
            "created_at": int(time.time()),
            "time_str": datetime.now().strftime("%m-%d %H:%M"),
            "room": room,
            "pov_seat": pov_seat,
            "pov_name": str(pov_data.get("name") or ""),
            "rank": rank,
            "score": int(pov_data.get("score", 25000)),
            "overall_play": play_sc,
            "bad_count": int(pov_data.get("bad_moves", 0)),
            "model_tag": review_res.get("model_tag"),
            "score_version": review_res.get("score_version"),
            "ledger_version": review_res.get("ledger_version"),
            "seats": _compact_seats(seats),
        }
        if isinstance(parsed.get("dojo_majsoul"), dict):
            entry["converted"] = True
            entry["seat_detected"] = parsed["dojo_majsoul"].get("seat_detected", False)
        if "seat_detected" in review_res:
            entry["seat_detected"] = review_res["seat_detected"] is True
        if report_key:
            entry["report_key"] = report_key
        _publish_unlocked(entries, entry, raw_bytes)
        for path in replaced:
            _remove_unused(path, [entry, *entries])
    return entry


def save_dojo_snapshot(payload: dict, category: str) -> dict:
    """Save a Dojo puzzle or live-play snapshot JSON into `replays/puzzles/` or `replays/plays/`."""
    _ensure_dirs()
    cat = "puzzle" if category == "puzzle" else "play"
    ts = datetime.now().strftime("%Y%m%d_%H%M%S")
    rd_lbl = (payload.get("round") or {}).get("label") or "东1局"
    turn = (payload.get("round") or {}).get("turn") or 0
    if cat == "puzzle":
        stage = payload.get("stage") or "一念之间"
        fname = f"{ts}_{_safe_name(stage, 10)}_{_safe_name(rd_lbl, 8)}_第{turn}巡.json"
        title = f"{rd_lbl} · 第{turn}巡"
        subtitle = stage
    else:
        sc = (payload.get("self") or {}).get("score")
        sc_str = f"{sc}点" if sc is not None else ""
        fname = f"{ts}_{_safe_name(rd_lbl, 8)}_第{turn}巡_{_safe_name(sc_str, 10)}.json"
        title = f"{rd_lbl} · 第{turn}巡"
        subtitle = sc_str or "实战存档"

    sub_name = "puzzles" if cat == "puzzle" else "plays"
    rel_path = f"{sub_name}/{fname}"
    entry_id = f"{cat[:2]}_{uuid.uuid4().hex[:10]}"

    with _locked_index():
        entries = _load_index_unlocked()
        raw = json.dumps(payload, ensure_ascii=False, indent=2, allow_nan=False).encode("utf-8")
        entry = {
            "id": entry_id,
            "category": cat,
            "filename": fname,
            "rel_path": rel_path,
            "created_at": int(time.time()),
            "time_str": datetime.now().strftime("%m-%d %H:%M"),
            "title": title,
            "subtitle": subtitle,
        }
        _publish_unlocked(entries, entry, raw)
    return entry


def list_entries(category: str = "all") -> List[dict]:
    """Hide unavailable files without changing the index on a read."""
    with _locked_index():
        entries = _load_index_unlocked()
        kept = [e for e in entries if (REPLAYS_DIR / e["rel_path"]).is_file()]
    if category in ("majsoul", "puzzle", "play"):
        return [e for e in kept if e.get("category") == category]
    return kept


@contextmanager
def locked_entry_bytes(entry_id: str):
    """Keep the event source stable through a short review progress commit."""
    with _locked_index():
        entries = _load_index_unlocked()
        meta = next((e for e in entries if e.get("id") == entry_id), None)
        if not meta:
            raise FileNotFoundError("未找到该牌谱记录")
        fpath = REPLAYS_DIR / meta["rel_path"]
        if not fpath.is_file():
            raise FileNotFoundError("本地牌谱文件已被移除")
        yield meta, fpath.read_bytes()


def load_entry_bytes(entry_id: str) -> Tuple[dict, bytes]:
    with locked_entry_bytes(entry_id) as payload:
        return payload


def delete_entry(entry_id: str) -> bool:
    with _locked_index():
        entries = _load_index_unlocked()
        meta = next((e for e in entries if e.get("id") == entry_id), None)
        if not meta:
            return False
        entries = [e for e in entries if e.get("id") != entry_id]
        _save_index_unlocked(entries)
        _remove_unused(meta["rel_path"], entries)
    return True

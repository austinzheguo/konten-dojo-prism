"""Seat-ordered results for a local replay, without names or hand information."""
from __future__ import annotations

import json
import math
import re

from board_utils import seats_by_rank
from review_paipu import load_paipu_bytes, round_label


_TIERS = ("初心", "雀士", "雀杰", "雀豪", "雀圣")


def _level(value):
    """Accept four-player Mahjong Soul IDs and explicit Mahjong Soul labels only."""
    if isinstance(value, dict):
        value = value.get("id")
    if isinstance(value, str):
        text = value.strip().replace("聖", "圣").replace("傑", "杰")
        match = re.fullmatch(r"(初心|雀士|雀杰|雀豪|雀圣)\s*(?:★?([1-3])|(★{1,3}))", text)
        if match:
            return match[1] + (match[2] or str(len(match[3])))
        if re.fullmatch(r"魂天(?:\s*(?:Lv\.?)?\s*(?:[1-9]|1[0-9]|20))?", text, re.I):
            return "魂天"
        if not re.fullmatch(r"[0-9]{5}", text):
            return None
        value = int(text)
    if type(value) is int:
        # https://github.com/SAPikachu/amae-koromo/blob/master/src/data/types/level.ts
        tier, star = divmod(value - 10000, 100)
        if 1 <= tier <= 5 and 1 <= star <= 3:
            return _TIERS[tier - 1] + str(star)
        if value == 10601 or 10701 <= value <= 10720:
            return "魂天"
    return None


def _by_seat(rows):
    """Final results are usually in placement order, not seat order."""
    out = [{} for _ in range(4)]
    for row in rows or []:
        seat = row.get("seat") if isinstance(row, dict) else None
        if isinstance(seat, str) and re.fullmatch("[0-3]", seat):
            seat = int(seat)
        if type(seat) is int and 0 <= seat < 4:
            out[seat] = row
    return out


def _four(scores):
    if (not isinstance(scores, list) or len(scores) != 4 or
            any(type(score) is not int or score % 100 for score in scores)):
        raise ValueError("牌谱缺少有效的四家点数")
    return list(scores)


def _final_scores(game, data, results):
    last = game["rounds"][-1]
    start = _four(last["scores_start"])
    pot = last["liqibang"] * 1000
    total = sum(start) + pot
    paid = [ev["actor"] for ev in last["events"] if ev["type"] == "reach_accepted"]
    draw = any(ev["type"] == "ryukyoku" for ev in last["events"])
    # The native and dojo converters default to 4 x 25000 when no match
    # settlement was exported. Never mistake that placeholder for a real tie.
    if data.get("format") == "dojo_mjai":
        explicit = bool(data.get("final_scores"))
    else:
        explicit = "rounds" not in data or all("partPoint1" in row for row in results)
    if explicit:
        # Includes Tenhou/6 sc, which the shared converter normalizes to points.
        end = _four(game["final_scores"])
    else:
        if not draw and not last["hora_info"] and not any(ev["type"] == "hora" for ev in last["events"]):
            raise ValueError("牌谱缺少末局结算")
        deltas = _four(last["deltas"])
        if not draw and not any(deltas):
            raise ValueError("牌谱缺少和牌点数")
        end = [a + b for a, b in zip(start, deltas)]
        # Native deltas normally start after riichi payments. Some exports
        # already report net changes, so only subtract unpaid deposits once.
        if sum(deltas) == (0 if draw else pot + len(paid) * 1000):
            for seat in paid:
                end[seat] -= 1000
    missing = total - sum(end)
    if draw and missing > 0 and missing == pot + len(paid) * 1000:
        # A converted final draw can omit the match-end award to the leader.
        # Ties are resolved by original seat, before any POV rotation.
        end[seats_by_rank(end)[0]] += missing
    elif missing:
        raise ValueError("末局结算与供托点数不符")
    return end


def summary(raw: bytes) -> dict:
    """Return public scoring fields in original seat order. Unknown grades stay null."""
    game = load_paipu_bytes(raw)
    hands = game["rounds"]
    if not hands:
        raise ValueError("牌谱没有有效的小局")
    data = json.loads(raw) if raw.lstrip().startswith(b"{") else {}
    head = data.get("head") or {}
    players = _by_seat(head.get("players"))
    results = _by_seat(head.get("finalResults"))
    levels = [_level(p.get("level")) for p in players]
    dan = data.get("dan")
    if isinstance(dan, list) and len(dan) == 4:
        levels = [known or _level(tag) for known, tag in zip(levels, dan)]
    grading = []
    for row in results:
        grade = row.get("gradingScore")
        grading.append(grade if type(grade) is int or
                       (type(grade) is float and math.isfinite(grade)) else None)
    final = _final_scores(game, data, results)
    rounds = []
    for i, hand in enumerate(hands):
        # A multi-ron can repeat the entire hand delta for each winner.
        # Use the next authoritative scoreboard instead of adding hora events.
        end = hands[i + 1]["scores_start"] if i + 1 < len(hands) else final
        wins = hand["hora_info"] or [e for e in hand["events"] if e["type"] == "hora"]
        winners = [ev.get("actor") for ev in wins]
        losers = [ev.get("target") for ev in wins if ev.get("target") != ev.get("actor")]
        if (any(type(s) is not int or not 0 <= s < 4 for s in [*winners, *losers]) or
                len(set(losers)) > 1 or len(set(winners)) != len(winners) or
                (len(winners) > 1 and len(losers) != len(winners)) or set(losers).intersection(winners)):
            raise ValueError("牌谱和牌座位无效")
        rounds.append({
            "idx": hand["idx"],
            "label": round_label(hand["chang"], hand["ju"], hand["ben"]),
            "start": _four(hand["scores_start"]),
            "end": _four(end),
            "winners": winners,
            "loser": losers[0] if losers else None,
        })
    return {"rounds": rounds, "levels": levels, "grading": grading, "final_scores": final}

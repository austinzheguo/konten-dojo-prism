"""Seat-ordered results for a local replay, without names or hand information."""
from __future__ import annotations

import gzip
import json
import math
import re

from replay_settlement import by_seat, four_points, winning_seats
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


def summary(raw: bytes) -> dict:
    """Return public scoring fields in original seat order. Unknown grades stay null."""
    if raw[:2] == b"\x1f\x8b":
        raw = gzip.decompress(raw)
    raw = raw.removeprefix(b"\xef\xbb\xbf")
    game = load_paipu_bytes(raw)
    hands = game["rounds"]
    if not hands:
        raise ValueError("牌谱没有有效的小局")
    data = json.loads(raw) if raw.lstrip().startswith(b"{") else {}
    head = data.get("head") or {}
    players = by_seat(head.get("players"), ordered=True)
    results = by_seat(head.get("finalResults") or head.get("final_results"))
    levels = [_level(p.get("level")) for p in players]
    dan = data.get("dan")
    if isinstance(dan, list) and len(dan) == 4:
        levels = [known or _level(tag) for known, tag in zip(levels, dan)]
    grading = []
    for row in results:
        grade = row.get("gradingScore", row.get("grading_score"))
        grading.append(grade if type(grade) is int or
                       (type(grade) is float and math.isfinite(grade)) else None)
    final = four_points(game["final_scores"])
    rounds = []
    for i, hand in enumerate(hands):
        # A multi-ron can repeat the entire hand delta for each winner.
        # Use the next authoritative scoreboard instead of adding hora events.
        end = hands[i + 1]["scores_start"] if i + 1 < len(hands) else final
        winners, loser = winning_seats(hand["hora_info"])
        rounds.append({
            "idx": hand["idx"],
            "label": round_label(hand["chang"], hand["ju"], hand["ben"]),
            "start": four_points(hand["scores_start"]),
            "end": four_points(end),
            "winners": winners,
            "loser": loser,
        })
    return {"rounds": rounds, "levels": levels, "grading": grading, "final_scores": final}

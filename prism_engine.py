"""Epsilon-Prism v760 policy with RiichiEnv / MJAI action conversion."""
import json
import math
import os
import random
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from typing import Any, Dict, List, Optional, Tuple

import numpy as np
import riichi
import riichienv

from prism_runtime import PrismWorker

# Preserve the dojo's external action IDs and gap display, NOT the old network.
ACTION_SPACE = 46
SCORE_SCALE = 200.0
DISP_TEMP = 0.002 * SCORE_SCALE
Q_BEST_MAX = 0.002 * SCORE_SCALE
Q_BAD_MIN = 0.005 * SCORE_SCALE


def is_near_best(gap: float) -> bool:
    """First choice or strictly below Epsilon reviewer's inaccuracy boundary."""
    return gap < Q_BEST_MAX


# 37 tile names matching libriichi action indices 0..36
TILE_NAMES_37 = (
    [f"{i}m" for i in range(1, 10)]
    + [f"{i}p" for i in range(1, 10)]
    + [f"{i}s" for i in range(1, 10)]
    + ["E", "S", "W", "N", "P", "F", "C"]
    + ["5mr", "5pr", "5sr"]
)

TILE_CN = {
    "1m": "一万", "2m": "二万", "3m": "三万", "4m": "四万", "5m": "五万",
    "6m": "六万", "7m": "七万", "8m": "八万", "9m": "九万", "5mr": "赤五万",
    "1p": "一筒", "2p": "二筒", "3p": "三筒", "4p": "四筒", "5p": "五筒",
    "6p": "六筒", "7p": "七筒", "8p": "八筒", "9p": "九筒", "5pr": "赤五筒",
    "1s": "一索", "2s": "二索", "3s": "三索", "4s": "四索", "5s": "五索",
    "6s": "六索", "7s": "七索", "8s": "八索", "9s": "九索", "5sr": "赤五索",
    "E": "东", "S": "南", "W": "西", "N": "北", "P": "白", "F": "发", "C": "中",
}

DIFFICULTY_PRESETS = {
    "konten": {
        "label": "魂天 (满血 Epsilon-Prism v760)",
        "short": "魂天",
        "epsilon": 0.0,
        "temp": 0.15,
        "top_p": 1.0,
    },
    "saint": {
        "label": "雀圣 (微扰动)",
        "short": "雀圣",
        "epsilon": 0.30,
        "temp": 0.60,
        "top_p": 0.88,
    },
    "master": {
        "label": "雀豪 (中等难度)",
        "short": "雀豪",
        "epsilon": 0.55,
        "temp": 1.20,
        "top_p": 0.90,
    },
    "expert": {
        "label": "雀杰 (入门难度)",
        "short": "雀杰",
        "epsilon": 0.80,
        "temp": 2.10,
        "top_p": 0.92,
    },
}


class _LegalMask:
    """libriichi callback used solely to flag decisions in historical replays.

    'mortal' names the native extension's 46-slot ABI. The observations are
    discarded. The callback's placeholder action is never played or graded.
    """
    engine_type = "mortal"
    version = 4
    is_oracle = False
    enable_rule_based_agari_guard = False
    name = "dojo-rules"
    enable_quick_eval = False
    mask = None

    def react_batch(self, obs, masks, _invisible_obs):
        self.mask = masks[-1]
        n = len(masks)
        return ([45 if m[45] else int(np.argmax(m)) for m in masks],
                [[0.] * ACTION_SPACE] * n, [[False] * ACTION_SPACE] * n, [True] * n)


class PlayerView:
    """One local game-state tracker and only the current seat's public MJAI history."""

    def __init__(self, seat: int, quick_eval=True):
        self.seat = int(seat)
        self._cap = _LegalMask()
        self._bot = riichi.mjai.Bot(self._cap, self.seat)
        self.events = []
        self.last_discard_actor = 0
        self.quick_eval = quick_eval
        self._selected = None
        self._declaring = False
        self._reach_tile = None

    def _apply(self, raw, capture=False):
        ev = json.loads(raw)
        kind = ev["type"]
        actor = ev.get("actor")
        if kind == "start_kyoku":
            self.events.clear()
            ev["tehais"] = [hand if i == self.seat else ["?"] * 13
                            for i, hand in enumerate(ev["tehais"])]
            # Local replay formats may include the seeded wall. Never pass it on.
            ev = {k: ev[k] for k in ("type", "bakaze", "kyoku", "oya", "scores",
                                     "honba", "kyotaku", "dora_marker", "tehais")}
            raw = json.dumps(ev, separators=(",", ":"))
        elif kind == "tsumo" and actor != self.seat:
            raw = json.dumps({"type": kind, "actor": actor, "pai": "?"}, separators=(",", ":"))
        elif kind == "dahai":
            self.last_discard_actor = actor
            if "tsumogiri" not in ev:
                raw = json.dumps(dict(ev, tsumogiri=False), separators=(",", ":"))
        if kind == "start_kyoku" or self.events:
            self.events.append(raw)
        self._declaring = kind == "reach" and actor == self.seat
        self._reach_tile = (self._selected.get("pai") if self._declaring and self._selected
                            and self._selected["type"] == "reach" else None)
        self._selected = None
        self._cap.mask = None
        self._bot.react(raw, can_act=capture and kind == "dahai" and actor != self.seat)

    def update(self, ev_str):
        self._apply(ev_str)

    def update_events(self, ev_strs, encode_last=False):
        for i, raw in enumerate(ev_strs):
            self._apply(raw, encode_last and not self.quick_eval and i == len(ev_strs) - 1)

    def queue_events(self, ev_strs):
        self.update_events(ev_strs)

    def request(self):
        if not self.events:
            raise ValueError("Prism needs a start_kyoku and the acting seat's events")
        # RiichiEnv splits declaration and discard. Prism scores the pair in one go.
        return {"seat": self.seat, "events": self.events[:-1] if self._declaring else self.events}

    @property
    def cached_mask(self):
        return self._cap.mask

    @property
    def _rs(self):
        return self._bot.state

    @property
    def akas_in_hand(self):
        return self._rs.akas_in_hand

    @property
    def shanten(self) -> int:
        return int(self._rs.shanten)

    @property
    def waits(self):
        return self._rs.waits

    @property
    def at_furiten(self) -> bool:
        return bool(self._rs.at_furiten)

    @property
    def at_turn(self) -> int:
        return int(self._rs.at_turn)

    @property
    def self_riichi_accepted(self) -> bool:
        return bool(self._rs.self_riichi_accepted)

    @property
    def self_riichi_declared(self) -> bool:
        return bool(self._rs.self_riichi_declared)

    def last_self_tsumo(self):
        return self._rs.last_self_tsumo()

    def last_kawa_tile(self):
        return self._rs.last_kawa_tile()

    def ankan_candidates(self):
        return self._rs.ankan_candidates()

    def kakan_candidates(self):
        return self._rs.kakan_candidates()


# ---------------------------------------------------------------------------
# Tile & action conversion helpers
# ---------------------------------------------------------------------------
def tile136_to_mjai(tid: int) -> str:
    if tid == 16:
        return "5mr"
    if tid == 52:
        return "5pr"
    if tid == 88:
        return "5sr"
    return TILE_NAMES_37[tid // 4]


def mjai_to_deaka(s: str) -> str:
    return s[:-1] if s.endswith("r") else s


def tile_next(s: str) -> str:
    d = mjai_to_deaka(s)
    return f"{int(d[0]) + 1}{d[1]}"


def tile_prev(s: str) -> str:
    d = mjai_to_deaka(s)
    return f"{int(d[0]) - 1}{d[1]}"


def akaize_if_5(s: str) -> str:
    return (s + "r") if s in ("5m", "5p", "5s") else s


def mjai_to_label(mj: dict, fallback_idx: int = 45) -> str:
    """Format a concrete MJAI action dict into a clear Chinese label with exact tile name(s)."""
    t = mj.get("type")
    if t == "dahai":
        p = mj.get("pai", "")
        return f"切 {TILE_CN.get(p, p)} ({p})"
    if t == "reach":
        p = mj.get("pai")
        return f"立直·切 {TILE_CN.get(p, p)} ({p})" if p else "立直"
    if t == "chi":
        p = mj.get("pai", "")
        cons = mj.get("consumed", [])
        c_str = "".join(cons)
        return f"吃 {TILE_CN.get(p, p)} ({c_str})" if c_str else f"吃 {TILE_CN.get(p, p)}"
    if t == "pon":
        p = mj.get("pai", "")
        used = "".join(mj.get("consumed", [])) or p
        return f"碰 {TILE_CN.get(p, p)} ({used})" if p else "碰"
    if t == "daiminkan":
        p = mj.get("pai", "")
        return f"大明杠 {TILE_CN.get(p, p)} ({p})" if p else "大明杠"
    if t == "ankan":
        cons = mj.get("consumed", [])
        p = cons[0] if cons else ""
        return f"暗杠 {TILE_CN.get(p, p)} ({p})" if p else "暗杠"
    if t == "kakan":
        p = mj.get("pai", "")
        return f"加杠 {TILE_CN.get(p, p)} ({p})" if p else "加杠"
    if t == "hora":
        return "自摸" if mj.get("actor") == mj.get("target") else "荣和"
    if t == "ryukyoku":
        return "九种九牌"
    if t == "none":
        return "跳过"
    if 0 <= fallback_idx <= 36:
        p = TILE_NAMES_37[fallback_idx]
        return f"切 {TILE_CN.get(p, p)} ({p})"
    return "跳过"


def action_idx_to_label(idx: int, state) -> str:
    if 0 <= idx <= 36:
        return f"切 {TILE_CN.get(TILE_NAMES_37[idx], TILE_NAMES_37[idx])} ({TILE_NAMES_37[idx]})"
    if idx == 37:
        return "立直"
    if idx in (38, 39, 40, 41, 42):
        try:
            if state is not None:
                mj = action_idx_to_mjai(idx, state, 0, None, None)
                if mj.get("type") != "none":
                    return mjai_to_label(mj, idx)
        except Exception:
            pass
    if idx == 38:
        return "吃 (低位)"
    if idx == 39:
        return "吃 (中位)"
    if idx == 40:
        return "吃 (高位)"
    if idx == 41:
        return "碰"
    if idx == 42:
        return "杠"
    if idx == 43:
        return "和牌"
    if idx == 44:
        return "九种九牌"
    return "跳过"


def action_idx_to_mjai(
    action_idx: int,
    state: PlayerView,
    actor: int,
    kan_tile_idx: Optional[int] = None,
    mask_row: Optional[np.ndarray] = None,
) -> dict:
    akas = state.akas_in_hand  # [bool, bool, bool] for 5m, 5p, 5s
    target_actor = state.last_discard_actor

    if 0 <= action_idx <= 36:
        pai = TILE_NAMES_37[action_idx]
        last_tsumo = state.last_self_tsumo()
        return {"type": "dahai", "actor": actor, "pai": pai, "tsumogiri": (last_tsumo == pai)}

    if action_idx == 37:
        return {"type": "reach", "actor": actor}

    if action_idx == 38:  # chi low
        pai = state.last_kawa_tile()
        first = tile_next(pai)
        second = tile_next(first)
        d = mjai_to_deaka(pai)
        use_aka = (d in ("3m", "4m") and akas[0]) or (d in ("3p", "4p") and akas[1]) or (d in ("3s", "4s") and akas[2])
        consumed = [akaize_if_5(first), akaize_if_5(second)] if use_aka else [first, second]
        return {"type": "chi", "actor": actor, "target": target_actor, "pai": pai, "consumed": consumed}

    if action_idx == 39:  # chi mid
        pai = state.last_kawa_tile()
        prev_t = tile_prev(pai)
        next_t = tile_next(pai)
        d = mjai_to_deaka(pai)
        use_aka = (d in ("4m", "6m") and akas[0]) or (d in ("4p", "6p") and akas[1]) or (d in ("4s", "6s") and akas[2])
        consumed = [akaize_if_5(prev_t), akaize_if_5(next_t)] if use_aka else [prev_t, next_t]
        return {"type": "chi", "actor": actor, "target": target_actor, "pai": pai, "consumed": consumed}

    if action_idx == 40:  # chi high
        pai = state.last_kawa_tile()
        last = tile_prev(pai)
        first = tile_prev(last)
        d = mjai_to_deaka(pai)
        use_aka = (d in ("6m", "7m") and akas[0]) or (d in ("6p", "7p") and akas[1]) or (d in ("6s", "7s") and akas[2])
        consumed = [akaize_if_5(first), akaize_if_5(last)] if use_aka else [first, last]
        return {"type": "chi", "actor": actor, "target": target_actor, "pai": pai, "consumed": consumed}

    if action_idx == 41:  # pon
        pai = state.last_kawa_tile()
        d = mjai_to_deaka(pai)
        use_aka = (pai == "5m" and akas[0]) or (pai == "5p" and akas[1]) or (pai == "5s" and akas[2])
        consumed = [akaize_if_5(d), d] if use_aka else [d, d]
        return {"type": "pon", "actor": actor, "target": target_actor, "pai": pai, "consumed": consumed}

    if action_idx == 42:  # kan (daiminkan if pass is legal, else ankan/kakan)
        is_reaction = bool(mask_row[45]) if mask_row is not None else False
        ankans = state.ankan_candidates()
        kakans = state.kakan_candidates()
        if is_reaction:
            tile = state.last_kawa_tile()
            d = mjai_to_deaka(tile)
            consumed = [d, d, d] if tile.endswith("r") else [akaize_if_5(d), d, d]
            return {"type": "daiminkan", "actor": actor, "target": target_actor, "pai": tile, "consumed": consumed}

        if kan_tile_idx is not None and 0 <= kan_tile_idx <= 36:
            tile = mjai_to_deaka(TILE_NAMES_37[kan_tile_idx])
        elif ankans:
            tile = ankans[0]
        elif kakans:
            tile = kakans[0]
        else:
            return {"type": "none"}

        if mjai_to_deaka(tile) in [mjai_to_deaka(x) for x in ankans]:
            d = mjai_to_deaka(tile)
            consumed = [akaize_if_5(d), d, d, d] if d in ("5m", "5p", "5s") else [d, d, d, d]
            return {"type": "ankan", "actor": actor, "consumed": consumed}

        d = mjai_to_deaka(tile)
        use_aka = (d == "5m" and akas[0]) or (d == "5p" and akas[1]) or (d == "5s" and akas[2])
        if use_aka:
            return {"type": "kakan", "actor": actor, "pai": akaize_if_5(d), "consumed": [d, d, d]}
        return {"type": "kakan", "actor": actor, "pai": d, "consumed": [akaize_if_5(d), d, d] if d in ("5m", "5p", "5s") else [d, d, d]}

    if action_idx == 43:
        is_reaction = bool(mask_row[45]) if mask_row is not None else False
        return {"type": "hora", "actor": actor, "target": target_actor if is_reaction else actor}

    if action_idx == 44:
        return {"type": "ryukyoku"}

    return {"type": "none"}


# ---------------------------------------------------------------------------
# Policy adapter
# ---------------------------------------------------------------------------
def _action_id(move):
    kind = move["type"]
    if kind == "dahai":
        return TILE_NAMES_37.index(move["pai"])
    if kind == "chi":
        rank = int(move["pai"][0])
        return 38 + sum(int(t[0]) < rank for t in move["consumed"])
    return {"reach": 37, "pon": 41, "daiminkan": 42, "ankan": 42,
            "kakan": 42, "hora": 43, "ryukyoku": 44, "none": 45}[kind]


def _candidates(state, raw_moves, legal=None):
    """Project scores onto the dojo's action slots; preserve concrete riichi choices."""
    allowed = {riichienv_action_to_idx(a) for a in legal} if legal is not None else None
    moves = {}
    for raw in raw_moves:
        move = dict(raw)
        score = float(move.pop("score"))
        if not math.isfinite(score):
            raise ValueError("Prism returned a non-finite utility")
        if state._declaring:
            if move["type"] != "reach":
                continue
            move["type"] = "dahai"
        idx = _action_id(move)
        if allowed is not None and idx not in allowed:
            continue
        if allowed is not None and idx in (38, 39, 40, 41, 42):
            options = [a for a in legal if riichienv_action_to_idx(a) == idx]
            if idx == 42:
                tile = mjai_to_deaka(move.get("pai") or move["consumed"][0])
                if not any(mjai_to_deaka(tile136_to_mjai(
                    a.tile if a.tile is not None else a.consume_tiles[0])) == tile for a in options):
                    continue
            elif not any(sorted(tile136_to_mjai(t) for t in a.consume_tiles) ==
                         sorted(move["consumed"]) for a in options):
                continue
        # Merge only equivalent discards (tsumogiri vs tedashi). A call
        # using a red five or a different kan is a distinct decision.
        action = 100 + TILE_NAMES_37.index(move["pai"]) if idx == 37 else idx
        key = (action, move["type"], move.get("pai"), tuple(sorted(move.get("consumed", ()))))
        if key not in moves or moves[key]["value"] < score:
            moves[key] = {"idx": action, "mjai": move, "value": score, "q": score * SCORE_SCALE}
    if not moves:
        raise ValueError(f"Prism has no matching action for seat {state.seat}: "
                         f"legal={allowed}, declaring={state._declaring}")
    return sorted(moves.values(), key=lambda c: -c["value"])


def _slot(move):
    return 37 if move["idx"] >= 100 else move["idx"]


def _choose(cands, difficulty):
    preset = DIFFICULTY_PRESETS.get(difficulty, DIFFICULTY_PRESETS["konten"])
    if len(cands) == 1 or cands[0]["idx"] == 43 or random.random() >= preset["epsilon"]:
        return cands[0]
    weights = [math.exp((c["q"] - cands[0]["q"]) / preset["temp"]) for c in cands]
    cutoff = sum(weights) * preset["top_p"]
    acc = 0.0
    for i, w in enumerate(weights):
        acc += w
        if acc >= cutoff:
            return random.choices(cands[:i+1], weights[:i+1])[0]
    return cands[0]


class PrismModel:
    _instance = None
    _instance_lock = threading.Lock()
    tag = "Epsilon-Prism v760"

    def __init__(self):
        self.worker = PrismWorker(os.environ.get("PRISM_DEVICE", "auto").lower())
        self.device_label = self.worker.device
        self.is_cuda = self.device_label.startswith("gpu")
        self.hw_profile = {"batch_rounds": 12 if self.is_cuda else 6,
                           "prefetch_depth": 1, "rollout_chunk_cap": 80}
        self._encode_pool = ThreadPoolExecutor(max_workers=min(6, os.cpu_count() or 2))
        print(f"[{self.tag}] 就绪 · {self.device_label}", flush=True)

    @classmethod
    def get(cls):
        with cls._instance_lock:
            if cls._instance is None:
                cls._instance = cls()
            return cls._instance

    def _batch(self, items, indices_only=False, cand_filter=None):
        rows = []
        for state, actor, _, *rest in items:
            if state.seat != actor:
                raise ValueError("Mismatched Prism point of view")
            rows.append(state.request())
        results = []
        for item, raw in zip(items, self.worker.predict(rows), strict=True):
            state, actor, difficulty, *rest = item
            cands = _candidates(state, raw, rest[0] if rest else None)
            # RiichiEnv asks for the discard separately. Keep the bot's sampled
            # declaration/discard pair when following up at a lower difficulty.
            follow = getattr(state, "_reach_tile", None)
            chosen = next((c for c in cands if follow and c["mjai"].get("pai") == follow), None)
            if chosen is None:
                chosen = _choose(cands, difficulty)
            idx = _slot(chosen)
            mj = chosen["mjai"]
            state._selected = mj
            kan = None
            if idx == 42:
                kan = TILE_NAMES_37.index(mj.get("pai") or mj["consumed"][0])
            if indices_only:
                results.append((idx, kan))
                continue
            best = cands[0]["q"]
            # Relative policy weights for display, never win probabilities.
            ws = [math.exp((c["q"] - best) / DISP_TEMP) for c in cands]
            total = sum(ws)
            q = np.full(ACTION_SPACE, -np.inf)
            probs = np.zeros(ACTION_SPACE)
            for c, weight in zip(cands, ws):
                slot = _slot(c)
                q[slot] = max(q[slot], c["q"])
                probs[slot] += weight / total
                c["label"] = mjai_to_label(c["mjai"], slot)
                c["prob"] = round(100 * weight / total, 1)
            mask = np.isfinite(q)
            greedy = _slot(cands[0])
            if cand_filter and not cand_filter(q, probs, mask):
                cands = []
            results.append({
                "chosen_idx": idx, "kan_tile_idx": kan, "greedy_idx": greedy,
                "best_q": best, "chosen_q": chosen["q"], "q_all": q.tolist(),
                "mask": mask.tolist(), "num_legal": int(mask.sum()), "mjai": mj,
                "top": cands[:5], "candidates": cands,
            })
        return results

    def evaluate_state(self, state, actor, difficulty="konten", legal=None):
        return self._batch([(state, actor, difficulty, legal)])[0]

    def evaluate_batch_indices(self, items):
        return self._batch(items, indices_only=True)

    def evaluate_batch(self, items, cand_filter=None):
        return self._batch(items, cand_filter=cand_filter)


_TID136_TO_IDX37 = tuple(
    34 if tid == 16 else (35 if tid == 52 else (36 if tid == 88 else tid // 4))
    for tid in range(136)
)
_IDX37_TO_T34 = tuple(4 if i == 34 else (13 if i == 35 else (22 if i == 36 else i)) for i in range(37))
_AT_DISCARD = riichienv.ActionType.DISCARD
_AT_RIICHI = riichienv.ActionType.RIICHI
_AT_CHI = riichienv.ActionType.CHI
_AT_PON = riichienv.ActionType.PON
_AT_KANS = (riichienv.ActionType.ANKAN, riichienv.ActionType.KAKAN, riichienv.ActionType.DAIMINKAN)
_AT_WINS = (riichienv.ActionType.TSUMO, riichienv.ActionType.RON)
_AT_KYUSHU = riichienv.ActionType.KYUSHU_KYUHAI
_AT_PASS = riichienv.ActionType.PASS


def riichienv_action_to_idx(act) -> int:
    """O(1) integer conversion from riichienv.Action to the dojo's 0..45 action index."""
    at = act.action_type
    if at == _AT_DISCARD:
        return _TID136_TO_IDX37[act.tile]
    if at == _AT_RIICHI:
        return 37
    if at == _AT_CHI:
        t34 = act.tile // 4
        c0, c1 = act.consume_tiles[0] // 4, act.consume_tiles[1] // 4
        if t34 < c0 and t34 < c1:
            return 38
        if t34 > c0 and t34 > c1:
            return 40
        return 39
    if at == _AT_PON:
        return 41
    if at in _AT_KANS:
        return 42
    if at in _AT_WINS:
        return 43
    if at == _AT_KYUSHU:
        return 44
    return 45


def match_idx_to_legal(
    legal: list,
    chosen_idx: int,
    kan_tile_idx: Optional[int] = None,
    obs=None,
    state: Optional[PlayerView] = None,
    actor: int = 0,
):
    """Direct O(len(legal)) integer action matching (zero string allocation on hot path)."""
    if state is not None and state._selected and _action_id(state._selected) == chosen_idx:
        selected = state._selected
        if 0 <= chosen_idx <= 36 and obs is not None and "tsumogiri" in selected:
            for act in legal:
                if (riichienv_action_to_idx(act) == chosen_idx and
                        (act.tile == obs.drawn_tile) == selected["tsumogiri"]):
                    return act
        if chosen_idx == 42 and kan_tile_idx is None:
            kan_tile_idx = TILE_NAMES_37.index(selected.get("pai") or selected["consumed"][0])
        if chosen_idx in (38, 39, 40, 41):
            consumed = sorted(selected.get("consumed", []))
            for act in legal:
                if (riichienv_action_to_idx(act) == chosen_idx and
                        sorted(tile136_to_mjai(x) for x in act.consume_tiles) == consumed):
                    return act
    if chosen_idx == 42 and kan_tile_idx is not None and 0 <= kan_tile_idx <= 36:
        want_t34 = _IDX37_TO_T34[kan_tile_idx]
        for a in legal:
            if a.action_type in _AT_KANS:
                tid = a.tile if a.tile is not None else (a.consume_tiles[0] if a.consume_tiles else -1)
                if tid >= 0 and (tid // 4) == want_t34:
                    return a

    for a in legal:
        if riichienv_action_to_idx(a) == chosen_idx:
            return a

    if 0 <= chosen_idx <= 36:
        want_t34 = _IDX37_TO_T34[chosen_idx]
        for a in legal:
            if a.action_type == _AT_DISCARD and (a.tile // 4) == want_t34:
                return a
    if obs is not None and state is not None:
        return match_mjai_to_legal(obs, action_idx_to_mjai(chosen_idx, state, actor, kan_tile_idx, state.cached_mask))
    for a in legal:
        if a.action_type == _AT_PASS:
            return a
    return legal[0]


def match_mjai_to_legal(obs, mjai_dict: dict):
    """Map an MJAI reaction dict to a legal riichienv.Action with safe fallbacks."""
    mjai_str = json.dumps(mjai_dict, separators=(",", ":"))
    act = obs.select_action_from_mjai(mjai_str)
    if act is not None:
        return act

    legal = obs.legal_actions()
    mtype = mjai_dict.get("type")
    if mtype == "hora":
        for a in legal:
            if a.action_type in (riichienv.ActionType.TSUMO, riichienv.ActionType.RON):
                return a
    if mtype == "reach":
        for a in legal:
            if a.action_type == riichienv.ActionType.RIICHI:
                return a
    if mtype == "none":
        for a in legal:
            if a.action_type == riichienv.ActionType.PASS:
                return a
    if mtype == "dahai":
        want_pai = mjai_dict.get("pai", "")
        want_deaka = mjai_to_deaka(want_pai)
        for a in legal:
            if a.action_type == riichienv.ActionType.DISCARD and tile136_to_mjai(a.tile) == want_pai:
                return a
        for a in legal:
            if a.action_type == riichienv.ActionType.DISCARD and mjai_to_deaka(tile136_to_mjai(a.tile)) == want_deaka:
                return a
    if mtype in ("pon", "chi", "daiminkan", "ankan", "kakan"):
        type_map = {
            "pon": riichienv.ActionType.PON,
            "chi": riichienv.ActionType.CHI,
            "daiminkan": riichienv.ActionType.DAIMINKAN,
            "ankan": riichienv.ActionType.ANKAN,
            "kakan": riichienv.ActionType.KAKAN,
        }
        want_t = type_map[mtype]
        want_consumed = sorted(mjai_to_deaka(x) for x in mjai_dict.get("consumed", []))
        for a in legal:
            if a.action_type == want_t:
                got_consumed = sorted(mjai_to_deaka(tile136_to_mjai(x)) for x in a.consume_tiles)
                if not want_consumed or got_consumed == want_consumed:
                    return a
        for a in legal:
            if a.action_type == want_t:
                return a
    if mtype == "ryukyoku":
        for a in legal:
            if a.action_type == riichienv.ActionType.KYUSHU_KYUHAI:
                return a

    for a in legal:
        if a.action_type == riichienv.ActionType.PASS:
            return a
    return legal[0]


def _self_test():
    """Run 1 complete 4-player East game with 4 Epsilon-Prism v760 agents at different difficulties."""
    model = PrismModel.get()
    env = riichienv.RiichiEnv(game_mode="4p-red-east")
    obs_map = env.reset()
    states = [PlayerView(i, quick_eval=False) for i in range(4)]
    diffs = ["konten", "saint", "master", "expert"]

    steps = 0
    t0 = time.time()
    while not env.done():
        actions = {}
        for p, obs in obs_map.items():
            evs = list(obs.new_events())
            legal = obs.legal_actions()
            if len(legal) == 1:
                states[p].update_events(evs, encode_last=False)
                actions[p] = legal[0]
            else:
                states[p].update_events(evs, encode_last=True)
                res = model.evaluate_state(states[p], p, diffs[p], legal)
                actions[p] = match_idx_to_legal(legal, res["chosen_idx"], obs=obs, state=states[p], actor=p)
        obs_map = env.step(actions)
        steps += 1
        if steps > 5000:
            raise RuntimeError("Game exceeded 5000 steps")

    dt = time.time() - t0
    print(f"4xEpsilon-Prism v760 East game finished cleanly in {steps} steps ({dt:.2f}s)!")
    print("Final scores:", env.scores(), "ranks:", env.ranks())


if __name__ == "__main__":
    _self_test()

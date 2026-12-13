"""Generate a legal four-player position using only the acting player's history."""

from collections import Counter

import riichienv

from majsoul_bridge import (
    _find_action_idx_for_ev,
    _find_pass_idx,
    _is_reaction_phase,
    _synthesize_wall_from_events,
)
from prism_engine import tile136_to_mjai


_TILE_NAMES = tuple(map(tile136_to_mjai, range(136)))
_FACE_ID = {face: i // 4 for i, face in enumerate(_TILE_NAMES)}
_OPEN_CALLS = {"chi", "pon", "daiminkan"}
_ACTIONS = _OPEN_CALLS | {"ankan", "kakan", "dahai", "reach"}


def _take_from_hand(event):
    kind = event["type"]
    if kind in ("dahai", "kakan"):
        # For kakan, consumed refers to the three tiles of the previous pon.
        return [event["pai"]]
    if kind in _OPEN_CALLS or kind == "ankan":
        return event["consumed"]
    return []


def _sample_hand(pool, size, exchanges, riichi, safe, rng):
    """Approximate hand development with a public budget of tile exchanges.

    A uniformly random 13-tile hand late in a round would almost never be
    tenpai. Each opportunity proposes a shanten-minimizing replacement.
    The trial tiles are proposals, not the simulated wall.
    Riichi is hard evidence of tenpai, so continue searching for that shape.
    """
    for _ in range(16 if riichi else 1):
        order = rng.sample(pool, len(pool))
        hand = order[:size]
        limit = 48 if riichi else exchanges
        for tile in order[size:size + limit]:
            if riichienv.calculate_shanten(hand) == 0:
                break
            trial = hand + [tile]
            rng.shuffle(trial)
            hand = min((trial[:i] + trial[i + 1:] for i in range(size + 1)),
                       key=riichienv.calculate_shanten)
        if not riichi:
            return hand
        if riichienv.calculate_shanten(hand) != 0:
            continue
        # Avoid furiten and waits that would normally have ended the round
        # after the declaration. This is a prior, not a rule banning furiten.
        if not any(riichienv.calculate_shanten(hand + [face * 4]) == -1
                   for face in safe if sum(t // 4 == face for t in hand) < 4):
            return hand
    return None


class PublicRolloutSampler:
    """A reusable, redacted snapshot. Never stores or reads opponents' tiles.

    Replaying the sampled history through the rules engine rebuilds simultaneous
    claim windows, furiten and riichi flags. Editing hands on a live snapshot
    would retain hidden state (notably another player's cached pon or ron).
    """

    def __init__(self, game_mode, events, pov):
        if not events or events[0].get("type") != "start_kyoku":
            raise ValueError("公开推演需要完整的一局记录。")
        self.game_mode = game_mode
        self.pov = pov
        self.others = [s for s in range(4) if s != pov]
        self.sizes = [13] * 4
        draws = [0] * 4
        hand_discards = [0] * 4
        opened = set()
        self.riichi = set()
        self.safe = [set() for _ in range(4)]
        start = events[0]
        opening = {k: start[k] for k in ("type", "bakaze", "oya", "kyoku", "honba",
                                          "kyotaku", "scores", "dora_marker")}
        opening["tehais"] = [list(start["tehais"][pov]) if s == pov else [] for s in range(4)]
        self.events = [opening]
        # Own discards and own meld contributions are already accounted for
        # by the initial hand and own draws. Count a called discard only once.
        known = Counter(opening["tehais"][pov])
        known[start["dora_marker"]] += 1
        for index, ev in enumerate(events[1:], 1):
            actor = ev.get("actor")
            kind = ev["type"]
            if kind == "tsumo":
                draws[actor] += 1
                self.sizes[actor] += 1
                if actor == pov:
                    known[ev["pai"]] += 1
                else:
                    ev = {"type": "tsumo", "actor": actor, "pai": "?"}
            elif kind == "dora":
                known[ev["dora_marker"]] += 1
            elif kind == "reach":
                self.riichi.add(actor)
            elif kind in _ACTIONS:
                if kind in _OPEN_CALLS:
                    opened.add(actor)
                if kind == "dahai" and not ev["tsumogiri"]:
                    hand_discards[actor] += 1
                removed = _take_from_hand(ev)
                self.sizes[actor] -= len(removed)
                if actor != pov:
                    known.update(removed)
                if kind == "dahai":
                    self.safe[actor].add(_FACE_ID[ev["pai"]])
                    if index < len(events) - 1:
                        for player in self.riichi:
                            self.safe[player].add(_FACE_ID[ev["pai"]])
            elif kind != "reach_accepted":
                raise ValueError("公开推演遇到不支持的局面事件。")
            self.events.append(ev)
        # A closed hand cannot improve on a tsumogiri. Open hands progress
        # through calls too, so retain the turn-based approximation for them.
        # Riichi overrides both estimates with a hard tenpai constraint.
        self.exchanges = [draws[s] if s in opened else hand_discards[s] for s in range(4)]
        self.pool = []
        for tid, face in enumerate(_TILE_NAMES):
            if known[face]:
                known[face] -= 1
            else:
                self.pool.append(tid)
        if any(known.values()) or any(self.sizes[p] not in (1, 4, 7, 10, 13) for p in self.others):
            raise ValueError("公开信息中的牌数不一致，无法推演。")

    def _history(self, rng):
        order = list(self.others)
        rng.shuffle(order)
        order.sort(key=lambda s: s not in self.riichi)
        hidden = {}
        pool = self.pool
        for s in order:
            sample = _sample_hand(pool, self.sizes[s], self.exchanges[s], s in self.riichi,
                                  self.safe[s], rng)
            if sample is None:
                return None
            taken = set(sample)
            hidden[s] = [_TILE_NAMES[t] for t in sample]
            pool = [t for t in pool if t not in taken]

        # Reverse the public actions to fill private draws and starting hands.
        # A tsumogiri fixes its preceding draw. A hand discard must survive
        # reversing that draw, even if two copies have identical faces.
        events = list(self.events)
        draw_from_end = {}
        for i in range(len(events) - 1, 0, -1):
            ev = events[i]
            seat = ev.get("actor")
            if seat not in hidden:
                continue
            hand = hidden[seat]
            kind = ev["type"]
            if kind == "tsumo":
                use_last = draw_from_end.pop(seat)
                tile = hand.pop(-1 if use_last else rng.randrange(len(hand) - 1))
                events[i] = dict(ev, pai=tile)
            elif kind == "dahai":
                hand.append(ev["pai"])
                draw_from_end[seat] = ev["tsumogiri"]
            elif kind in ("ankan", "kakan"):
                hand.extend(_take_from_hand(ev))
                draw_from_end[seat] = True
            elif kind in _OPEN_CALLS:
                hand.extend(_take_from_hand(ev))
                draw_from_end.pop(seat, None)
        events[0] = dict(events[0], tehais=[hidden[s] if s in hidden else events[0]["tehais"][s]
                                           for s in range(4)])
        return events

    def _replay(self, events, rng):
        start = events[0]
        seed = rng.randrange(1 << 31)
        # The synthesizer fills every unobserved slot, including dead wall and
        # ura indicators, from the remaining tile pool using this fresh seed.
        wall = _synthesize_wall_from_events({"events": events, "oya": start["oya"], "idx": seed})
        env = riichienv.RiichiEnv(self.game_mode, seed=seed)
        obs = env.reset(oya=start["oya"], round_wind="ESWN".index(start["bakaze"]),
                        scores=start["scores"], honba=start["honba"],
                        kyotaku=start["kyotaku"], wall=wall)
        for event in events[1:]:
            kind = event["type"]
            if kind == "tsumo" and _is_reaction_phase(obs):
                obs = env.step({s: _find_pass_idx(o)[1] for s, o in obs.items()})
            elif kind in _ACTIONS:
                seat = event["actor"]
                result = _find_action_idx_for_ev(obs[seat], event) if seat in obs else None
                if not result:
                    return None
                actions = {seat: result[1]}
                for s, o in obs.items():
                    if s != seat:
                        passed = _find_pass_idx(o)
                        if not passed:
                            return None
                        actions[s] = passed[1]
                obs = env.step(actions)
        # Reject samples which changed a public event or did not reach this
        # exact decision (e.g. a kan after riichi that changes the waits).
        history = env.mjai_log[1:]
        if self.pov not in obs or len(history) != len(events):
            return None
        if history[1:] != events[1:]:
            return None
        return env, history

    def sample(self, rng):
        for _ in range(5):
            events = self._history(rng)
            if events is not None:
                world = self._replay(events, rng)
                if world is not None:
                    return world
        # No fallback to the recorded hands, even in rare constrained positions.
        return None


def original_hand_world(env, events, rng):
    """Explicit hindsight comparison. Keep all hands and active claims intact."""
    world = env.clone()
    wall = list(world.wall)
    shown = set(world.dora_indicators)
    slots = [i for i, tid in enumerate(wall) if tid not in shown]
    unseen = [wall[i] for i in slots]
    rng.shuffle(unseen)
    for slot, tile in zip(slots, unseen, strict=True):
        wall[slot] = tile
    world.wall = wall
    return world, events

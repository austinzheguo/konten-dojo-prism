"""A review topic describes the opportunity, independently of the chosen move."""
import json
from types import SimpleNamespace
import unittest

from paipu_store import _compact_seats
from review_paipu import evaluate_game, load_paipu_bytes
from review_topics import PublicTable, decision_topic


def table(seat=3, mode="4p-red-half", wind="S", kyoku=4, scores=None):
    public = PublicTable(seat, mode)
    public.observe(dict(type="start_kyoku", scores=scores or [25000] * 4,
                        oya=kyoku-1, kyoku=kyoku, bakaze=wind))
    return public


class ReviewTopicsTests(unittest.TestCase):
    def test_priority_uses_every_legal_candidate_before_the_choice(self):
        for slots, pressured, expected in (
            ([45, 41, 43], False, "win"), ([100, 0, 43], True, "win"),
            ([0, 42, 136], True, "riichi"), ([0, 37], False, "riichi"),
            ([45, 42], True, "call"), ([38, 45], False, "call"),
            ([0, 42], True, "kan"), ([44, 12], True, "special"),
            ([0, 1], True, "pressure"), ([0, 1], False, "discard"),
        ):
            for order in (slots, slots[::-1]):
                self.assertEqual(decision_topic([dict(idx=i) for i in order], pressured), expected)
        self.assertEqual(decision_topic([dict(idx=42, mjai=dict(type="daiminkan"))], False), "call")

    def test_pressure_counts_open_sets_of_one_opponent_only(self):
        public = table()
        for kind, actor in (("pon", 3), ("chi", 3), ("pon", 0), ("kakan", 0),
                            ("ankan", 0), ("chi", 1), ("reach_accepted", 3)):
            public.observe(dict(type=kind, actor=actor))
            self.assertFalse(public.pressure)
        public.observe(dict(type="daiminkan", actor=0))
        self.assertTrue(public.pressure)

    def test_last_round_and_extensions_use_starting_seat_order_not_dealer(self):
        for mode, wind, kyoku, late in (
            ("4p-red-east", "E", 3, False), ("4p-red-east", "E", 4, True),
            ("4p-red-east", "S", 1, True), ("4p-red-half", "E", 4, False),
            ("4p-red-half", "S", 3, False), ("4p-red-half", "S", 4, True),
            ("4p-red-half", "W", 1, True),
        ):
            for seat in range(4):
                self.assertEqual(table(seat, mode, wind, kyoku).avoid_four, late and seat >= 2)
        self.assertFalse(table(scores=[34000, 26000, 24100, 15900]).avoid_four)
        self.assertTrue(table(scores=[34000, 26000, 24000, 16000]).avoid_four)

    def test_unaccepted_declaration_cannot_shift_the_point_threshold(self):
        opening = [36000, 31000, 21000, 12000]
        public = table(scores=opening)
        public.observe(dict(type="reach", actor=2))
        public.observe(dict(type="dahai", actor=2))
        self.assertFalse(public.pressure or public.avoid_four)
        public.observe(dict(type="reach_accepted", actor=2))
        self.assertTrue(public.pressure and public.avoid_four)
        self.assertEqual(opening[2], 21000)

    def test_history_is_frozen_per_position_before_batch_scoring(self):
        hands = [h.split() for h in (
            "7m 8m 9m 1p 2p 3p 5p 6p 7p 9p C F F",
            "7m 8m 9m 1p 2p 3p 5p 6p 7p 9p C C F",
            "1m 1m 1m 2m 3m 4m 1s 2s 3s 4p 6p N N",
            "1m 2m 3m 4m 5m 6m 1s 2s 3s 4p 6p E E",
        )]
        events = [dict(type="start_kyoku", tehais=hands, scores=[36000, 31000, 21000, 12000],
                       bakaze="S", kyoku=4, oya=3, honba=0, kyotaku=0, dora_marker="7p")]
        for seat, tile in ((3, "9s"), (0, "W"), (1, "W"), (2, "W"), (3, "9s")):
            events.append(dict(type="tsumo", actor=seat, pai=tile))
            if seat == 2:
                events.append(dict(type="reach", actor=seat))
            events.append(dict(type="dahai", actor=seat, pai=tile, tsumogiri=True))
            if seat == 2:
                events.append(dict(type="reach_accepted", actor=seat))
        events.extend([dict(type="ryukyoku", deltas=[0]*4), dict(type="end_kyoku")])
        data = json.dumps(dict(format="dojo_mjai", rounds=[dict(events=events)])).encode()
        game = load_paipu_bytes(data)

        def batch(rows):
            results = []
            for state, _, _ in rows:
                self_turn = json.loads(state.request()["events"][-1])["type"] == "tsumo"
                legal = [dict(idx=0, value=0, label="A"), dict(idx=26, value=-0.01, label="B")]
                results.append(dict(candidates=legal if self_turn else [dict(idx=45)]))
            return results

        report = evaluate_game(game, 3, SimpleNamespace(tag="test", evaluate_batch=batch))
        self.assertEqual(report["decisions"], 2)
        self.assertEqual(list(report["by_kind"]), ["dahai"])
        self.assertEqual(list(report["by_topic"]), ["discard", "pressure"])
        for group in report["by_topic"].values():
            self.assertEqual((group["decisions"], group["bad_count"]), (1, 1))
            self.assertEqual(group["overall_play"], report["overall_play"])
        stored, = _compact_seats([report])
        self.assertEqual(stored["by_topic"], report["by_topic"])
        self.assertEqual([(b["topic"], b["avoid_four"]) for b in stored["bads"]],
                         [("discard", False), ("pressure", True)])

    def test_old_items_do_not_acquire_fabricated_opportunity_labels(self):
        old, = _compact_seats([dict(rounds=[dict(bad_moves=[dict(ev_idx=15, kind="call", actual_idx=45)])])])
        self.assertNotIn("by_topic", old)
        self.assertNotIn("topic", old["bads"][0])
        self.assertNotIn("avoid_four", old["bads"][0])


if __name__ == "__main__":
    unittest.main()

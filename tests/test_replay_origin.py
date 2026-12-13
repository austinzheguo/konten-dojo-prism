"""Archive source and engine are different dimensions of a replay."""
import gzip
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import paipu_store as store
from review_paipu import evaluate_all_seats, load_paipu_bytes


def payload(**extra):
    row = [[0, 0, 0], [25000] * 4, [21], []]
    hands = [
        [11, 12, 13, 14, 15, 16, 31, 32, 33, 24, 26, 41, 41],
        [11, 11, 11, 12, 13, 14, 16, 31, 32, 33, 24, 44, 44],
        [17, 18, 19, 21, 22, 23, 25, 26, 27, 29, 47, 46, 46],
        [17, 18, 19, 21, 22, 23, 25, 26, 27, 29, 47, 47, 46],
    ]
    for seat, hand in enumerate(hands):
        row += [hand, [44] if seat == 0 else [], [60] if seat == 0 else []]
    row.append(["流局", [0] * 4])
    data = dict(name=list("ABCD"), title=["2026-12-13"], log=[row], rule=dict(disp="四人東風喰赤"))
    return json.dumps({**data, **extra}).encode()


def review(raw):
    model = SimpleNamespace(tag="test", evaluate_batch=lambda rows: [{"candidates": []} for row in rows])
    return evaluate_all_seats(load_paipu_bytes(raw), model)


class ReplayOriginTests(unittest.TestCase):
    def setUp(self):
        folder = Path(self.enterContext(TemporaryDirectory()))
        self.enterContext(patch.multiple(
            store, REPLAYS_DIR=folder, INDEX_PATH=folder / "index.json",
            SUBDIRS={key: folder / key for key in store.SUBDIRS}))

    def test_date_title_tenhou_file_keeps_rules_and_seat_even_via_shared_uploader(self):
        for meta in ({"_target_actor": 2}, {"dojo_tenhou": {"seat": 2}}):
            raw = payload(**meta)
            entry = store.archive_majsoul(raw, review(raw), source="majsoul")
            self.assertFalse(entry["room"].startswith("天凤"))
            self.assertEqual((entry["source"], entry["ruleset"], entry["game_mode"], entry["pov_seat"]),
                             ("tenhou", "tenhou", "4p-red-east", 2))
            self.assertTrue(load_paipu_bytes(raw)["rounds"][0]["events"][2]["tsumogiri"])

    def test_converted_majsoul_metadata_survives_bom_and_gzip(self):
        raw = gzip.compress(b"\xef\xbb\xbf" + payload(dojo_majsoul={"seat": 3, "seat_detected": True}))
        entry = store.archive_majsoul(raw, review(raw))
        self.assertEqual((entry["source"], entry["ruleset"], entry["pov_seat"]), ("majsoul", "mjsoul", 3))
        self.assertTrue(entry["converted"] and entry["seat_detected"])
        self.assertEqual(store.load_entry_bytes(entry["id"])[1], raw)

    def test_dojo_match_can_use_either_rule_and_is_never_an_online_game(self):
        for ruleset in ("tenhou", "mjsoul"):
            data = load_paipu_bytes(payload())
            data.update(format="dojo_mjai", room="自定义练习", ruleset=ruleset)
            raw = json.dumps(data).encode()
            entry = store.archive_majsoul(raw, review(raw), source="dojo")
            self.assertEqual((entry["source"], entry["ruleset"]), ("dojo", ruleset))

    def test_rescore_restores_metadata_without_changing_archived_bytes(self):
        raw = payload()
        result = review(raw)
        legacy = {k: v for k, v in result.items() if k not in ("source", "ruleset", "game_mode")}
        old = store.archive_majsoul(raw, legacy)
        self.assertEqual(old["source"], "majsoul")
        current = store.update_analysis(old, result)
        self.assertEqual((current["source"], current["ruleset"], current["game_mode"]),
                         ("tenhou", "tenhou", "4p-red-east"))
        self.assertEqual(store.load_entry_bytes(old["id"]), (current, raw))

    def test_pass_and_call_are_not_combined_in_archived_mistakes(self):
        moves = [dict(ev_idx=i, kind=kind, actual_idx=idx)
                 for i, (kind, idx) in enumerate([("call", 45), ("call", 41), ("reach", 130),
                                                  ("dahai", 30), ("kan", 42), ("hora", 43), ("kyushu", 44)])]
        seat, = store._compact_seats([{"rounds": [{"bad_moves": moves}]}])
        self.assertEqual([b["kind"] for b in seat["bads"]],
                         ["pass", "call", "reach", "dahai", "kan", "hora", "kyushu"])

    def test_full_and_archived_report_use_same_category_for_a_declined_pon(self):
        raw = payload()
        model = SimpleNamespace(tag="test", evaluate_batch=lambda rows: [dict(candidates=[
            dict(idx=41, value=0.0, label="碰"), dict(idx=45, value=-0.009, label="过"),
        ]) for _ in rows])
        report = evaluate_all_seats(load_paipu_bytes(raw), model)
        entry = store.archive_majsoul(raw, report)
        seat = next(s for s in report["seats"] if s["seat"] == 1)
        compact = next(s for s in entry["seats"] if s["seat"] == 1)
        self.assertEqual(seat["rounds"][0]["bad_moves"][0]["kind"], "pass")
        self.assertEqual(compact["bads"][0]["kind"], "pass")
        self.assertEqual(list(compact["by_kind"]), ["pass"])


if __name__ == "__main__":
    unittest.main()

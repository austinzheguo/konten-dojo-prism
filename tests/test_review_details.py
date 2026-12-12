"""Review and live-board details using synthetic data, without loading a model."""
import gzip
import unittest

from board_utils import compute_macro_play_bonus, reconstruct_kyoku_state, rotate_kyoku_state
from paipu_store import _compact_seats
from review_paipu import load_paipu_bytes


class ReviewDetailsTests(unittest.TestCase):
    def test_tenhou_xml_tsumogiri_uses_physical_tile_ids(self):
        # T1 / D0 and V19 / F18 discard the matching copy from the starting hand.
        xml = b"""<mjloggm>
          <INIT seed="0,0,0,0,0,64" ten="250,250,250,250" oya="0"
                hai0="0,3,4,5,6,7,8,9,10,11,12,13,14"
                hai1="20,21,22,23,24,25,26,27,28,29,30,31,32"
                hai2="18,33,34,35,36,37,38,39,40,41,42,43,44"
                hai3="45,46,47,48,49,50,51,52,53,54,55,56,57"/>
          <T1/><D0/><U2/><E2/><V19/><F18/><W16/><G16/>
        </mjloggm>"""
        for raw in (xml, gzip.compress(xml)):
            game = load_paipu_bytes(raw)
            events = game["rounds"][0]["events"]
            discards = [(e["actor"], e["pai"], e["tsumogiri"])
                        for e in events if e["type"] == "dahai"]
            self.assertEqual(discards, [(0, "1m", False), (1, "1m", True),
                                        (2, "5m", False), (3, "5mr", True)])

    def test_score_ties_keep_original_priority_for_every_pov(self):
        for scores, ranks in (
            ([25000] * 4, [1, 2, 3, 4]),
            ([18000, 32000, 18000, 32000], [3, 1, 4, 2]),
            ([32000, 28000, 40000, 0], [2, 3, 1, 4]),
        ):
            snap = reconstruct_kyoku_state([dict(type="start_kyoku", scores=scores, oya=2)])
            for pov in range(4):
                with self.subTest(scores=scores, pov=pov):
                    board = rotate_kyoku_state(snap, pov)
                    self.assertEqual(board["scores"], scores[pov:] + scores[:pov])
                    self.assertEqual(board["seat_ranks"], ranks[pov:] + ranks[:pov])

    def test_rank_includes_accepted_riichi_stick(self):
        snap = reconstruct_kyoku_state([
            dict(type="start_kyoku", scores=[25000] * 4),
            dict(type="reach", actor=0),
            dict(type="reach_accepted", actor=0),
        ])
        self.assertEqual(rotate_kyoku_state(snap, 1)["seat_ranks"], [1, 2, 3, 4])

    def test_fourth_without_deal_ins_gets_a_factual_tag(self):
        for luck in (59, 60, 74):
            self.assertEqual(compute_macro_play_bonus(luck, 4, 17000, 0), (0, "无铳吃四"))
        self.assertEqual(compute_macro_play_bonus(65, 4, 17000, 1), (0, "遗憾吃四"))

    def test_missing_gap_is_not_an_exact_match(self):
        moves = [{"ev_idx": 1}, {"ev_idx": 2, "q_loss": 0}, {"ev_idx": 3, "q_loss": 1.25}]
        seat, = _compact_seats([{"rounds": [{"bad_moves": moves}]}])
        self.assertEqual([m["q_loss"] for m in seat["bads"]], [None, 0, 1.25])


if __name__ == "__main__":
    unittest.main()

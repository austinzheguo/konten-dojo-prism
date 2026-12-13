"""Offline synthetic fixtures for the seat-ordered placement summary."""
import gzip
import json
import unittest

from replay_placement import summary


def _raw(data):
    return json.dumps(data, ensure_ascii=False).encode()


def _native(events, scores=None, **fields):
    return dict(index=1, chang=1, ju=3, ben=0, liqibang=0,
                scoresStart=scores or [25000] * 4, initialHands=[[]] * 4,
                events=[{"type": name, "data": data} for name, data in events]) | fields


def _draw(**fields):
    # A pre-existing stick, one new declaration, no noten transfer.
    row = [[7, 1, 1], [31000, 31000, 18000, 19000], [33], []]
    for seat in range(4):
        row.extend([[11] * 13, [24] if seat == 3 else [], ["r60"] if seat == 3 else []])
    row.append(["流局", [0, 0, 0, 0]])
    return _raw(dict(name=["A", "B", "C", "D"], dojo_majsoul={"seat": 3}, log=[row], **fields))


class ReplayPlacementTests(unittest.TestCase):
    def test_native_seat_order_double_ron_and_next_scoreboard(self):
        scores = [20000, 28000, 27000, 25000]
        final = [18000, 26000, 25000, 31000]
        first = _native([
            ("RecordDiscardTile", {"seat": 3, "tile": "5p", "isLiqi": True}),
            ("RecordDiscardTile", {"seat": 0, "tile": "3m"}),
            ("RecordHule", {"hules": [{"seat": 1}, {"seat": 2}],
                            "deltaScores": [-5000, 3000, 2000, 1000]}),
        ], index=6, ju=2)
        last = _native([
            ("RecordHule", {"hules": [{"seat": 3, "zimo": True}],
                            "deltaScores": [-2000, -2000, -2000, 6000]}),
        ], scores, index=7, ben=1)
        players = [dict(seat=s, nickname="private", accountId=999999, level={"id": code})
                   for s, code in [(1, 10401), (0, 10503), (3, 10403), (2, 10502)]]
        results = [dict(seat=s, partPoint1=final[s], gradingScore=grade)
                   for s, grade in [(3, 131), (1, 61), (2, -5), (0, -262)]]
        raw = _raw(dict(head=dict(players=players, finalResults=results), uuid="private",
                        rounds=[{"index": 0}, first, last]))
        self.assertEqual(summary(raw), {
            "rounds": [
                dict(idx=6, label="南3局", start=[25000] * 4, end=scores,
                     winners=[1, 2], loser=0),
                dict(idx=7, label="南4局·1本", start=scores, end=final,
                     winners=[3], loser=None),
            ],
            "levels": ["雀圣3", "雀豪1", "雀圣2", "雀豪3"],
            "grading": [-262, 61, -5, 131],
            "final_scores": final,
        })

    def test_native_no_final_results_and_raw_or_net_riichi_deltas(self):
        for delta in ([0, 5000, -4000, 0], [-1000, 5000, -4000, 0]):
            rd = _native([
                ("RecordDiscardTile", {"seat": 0, "tile": "9s", "isLiqi": True}),
                ("RecordDiscardTile", {"seat": 2, "tile": "1m"}),
                ("RecordHule", {"hules": [{"seat": 1}], "delta_scores": delta}),
            ])
            result = summary(_raw({"head": {}, "rounds": [rd]}))
            self.assertEqual(result["final_scores"], [24000, 30000, 21000, 25000])
            self.assertEqual(result["levels"], [None] * 4)
            self.assertEqual(result["grading"], [None] * 4)

    def test_metadata_masks_unknown_levels_and_preserves_native_zero(self):
        levels = [10701, 10720, 20401, None]
        head = dict(players=[dict(seat=i, level={"id": n}) for i, n in enumerate(levels)],
                    finalResults=[dict(seat=1, gradingScore=0), dict(seat=2, gradingScore=False)])
        rd = _native([("RecordNoTile", {})])
        result = summary(_raw({"head": head, "rounds": [rd]}))
        self.assertEqual(result["levels"], ["魂天", "魂天", None, None])
        self.assertEqual(result["grading"], [None, 0, None, None])

    def test_native_final_draw_keeps_a_paid_stick_out_of_the_declarers_score(self):
        rd = _native([
            ("RecordDiscardTile", {"seat": 3, "tile": "9p", "isLiqi": True}),
            ("RecordNoTile", {"scores": [{"deltaScores": [-1000, -1000, -1000, 3000]}]}),
        ], [31500, 31500, 20000, 16000], liqibang=1)
        result = summary(_raw({"head": {}, "rounds": [rd]}))
        self.assertEqual(result["final_scores"], [32500, 30500, 19000, 18000])

    def test_converted_draw_assigns_unclaimed_sticks_to_leader_by_starting_seat(self):
        result = summary(_draw())
        self.assertEqual(result["final_scores"], [33000, 31000, 18000, 18000])
        self.assertEqual(result["rounds"][0], dict(
            idx=1, label="南4局·1本", start=[31000, 31000, 18000, 19000],
            end=result["final_scores"], winners=[], loser=None))
        self.assertEqual(result["levels"], [None] * 4)
        self.assertEqual(result["grading"], [None] * 4)

    def test_converted_final_table_is_authoritative_and_sticks_are_not_added_twice(self):
        for unit in (1, 100):
            scores = [330 * unit, 0.1, 310 * unit, -0.2, 180 * unit, 0, 180 * unit, 0]
            result = summary(_draw(sc=scores, dan=["雀聖2", "雀傑★★", "三段", "private"]))
            self.assertEqual(result["final_scores"], [33000, 31000, 18000, 18000])
            self.assertEqual(result["levels"], ["雀圣2", "雀杰2", None, None])
            self.assertEqual(result["grading"], [None] * 4)

    def test_dojo_mjai_keeps_original_index_and_no_untrusted_label(self):
        events = [dict(type="start_kyoku", scores=[25000] * 4, bakaze="E", kyoku=4),
                  dict(type="hora", actor=1, target=3), dict(type="end_kyoku")]
        data = dict(format="dojo_mjai", final_scores=[25000, 51000, 25000, -1000],
                    rounds=[dict(idx=19, label="private", events=events)])
        result = summary(_raw(data))
        self.assertEqual(result["rounds"], [dict(
            idx=19, label="东4局", start=[25000] * 4, end=data["final_scores"],
            winners=[1], loser=3)])

    def test_tenhou_xml_and_gzip_read_match_score_in_points(self):
        xml = b"""<mjloggm>
          <INIT seed="7,0,0,0,0,64" ten="300,250,250,200" oya="3"
                hai0="0" hai1="1" hai2="2" hai3="3"/>
          <AGARI who="0" fromWho="1" sc="300,10,250,-10,250,0,200,0"
                 owari="310,7,240,0,250,0,200,-7"/>
        </mjloggm>"""
        for raw in (xml, gzip.compress(xml)):
            result = summary(raw)
            self.assertEqual(result["final_scores"], [31000, 24000, 25000, 20000])
            self.assertEqual(result["rounds"][0]["winners"], [0])
            self.assertEqual(result["rounds"][0]["loser"], 1)

    def test_unknown_settlements_are_not_replaced_with_a_tie_or_phantom_sticks(self):
        for raw in (_raw({"head": {}, "rounds": []}),
                    _raw({"head": {}, "rounds": [_native([])]}),
                    _raw({"head": {}, "rounds": [_native([
                        ("RecordHule", {"hules": [{"seat": 0, "zimo": True}]}),
                    ])]}),
                    _draw(sc=[300, 0, 300, 0, 180, 0, 180, 0])):
            with self.assertRaises(ValueError):
                summary(raw)

    def test_missing_deal_in_target_is_not_silently_marked_as_tsumo(self):
        data = dict(format="dojo_mjai", final_scores=[20000, 30000, 25000, 25000],
                    rounds=[dict(events=[dict(type="start_kyoku"), dict(type="hora", actor=1)])])
        with self.assertRaises(ValueError):
            summary(_raw(data))


if __name__ == "__main__":
    unittest.main()

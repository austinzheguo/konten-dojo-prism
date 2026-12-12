"""Offline Tenhou /6 converter regression tests with synthetic action streams."""
import json
import unittest

from review_paipu import load_paipu_bytes


def replay(turns, *, doras=None, result=None, **extra):
    hand = [11, 13, 14, 15, 18, 22, 26, 27, 32, 33, 34, 43, 44]
    row = [[0, 0, 0], [25000]*4, doras or [21], []]
    for s in range(4):
        take, discard = turns.get(s, ([], []))
        row.extend([hand, take, discard])
    row.append(result or ["流局", [0, 0, 0, 0]])
    data = {"name": ["A", "B", "C", "D"], "log": [row], **extra}
    return load_paipu_bytes(json.dumps(data).encode())


def actions(*args, **kwargs):
    return replay(*args, **kwargs)["rounds"][0]["events"][1:-2]


class TenhouJsonTests(unittest.TestCase):
    def test_exact_call_source_and_red(self):
        events = actions({0: ([51], [60]), 1: ([15], [60]), 2: (["p151551"], [21])})
        self.assertEqual([e["actor"] for e in events], [0, 0, 1, 1, 2, 2])
        self.assertEqual(events[4], {"type": "pon", "actor": 2, "target": 1,
                                     "pai": "5m", "consumed": ["5m", "5mr"]})
        with self.assertRaises(ValueError):
            actions({0: ([51], [60]), 2: (["15p1551"], [21])})
        with self.assertRaises(ValueError):
            actions({0: ([15], [60]), 2: (["p151551"], [21])})

    def test_repeated_discards_and_delayed_pon(self):
        # Seat 3 already has a pending pon from 0. Taking it on the first
        # opportunity leaves seat 0 waiting for a pon from seat 2.
        events = actions({0: ([15, "25p2525"], [60, 15]), 1: ([21], [60]),
                          2: ([25], [60]), 3: (["1515p15"], [23])})
        self.assertEqual([(e["actor"], e["target"]) for e in events if e["type"] == "pon"],
                         [(0, 2), (3, 0)])

    def test_ron_must_match_the_terminal_discarder(self):
        with self.assertRaises(ValueError):
            actions({0: ([15], [60]), 1: ([21], [60])},
                    result=["和了", [1000, 0, 0, -1000], [0, 3, 0]])

    def test_open_kan_placeholder_and_dora(self):
        for placeholder in ([], [0]):
            events = actions({0: ([51], [60]), 3: (["151515m51", 42], placeholder + [60])},
                             doras=[21, 41])
            self.assertEqual([x["type"] for x in events],
                             ["tsumo", "dahai", "daiminkan", "tsumo", "dahai", "dora"])
            self.assertEqual(events[2]["target"], 0)
            self.assertEqual(events[2]["pai"], "5mr")
            self.assertEqual(events[-2]["pai"], "S")

    def test_added_and_closed_kan(self):
        events = actions({0: ([51, 33], [60, 60]),
                          1: (["p511515", 15, 23], [27, "k15511515", 60]),
                          2: ([34], [60]), 3: ([45], [60])}, doras=[21, 22])
        kan = next(x for x in events if x["type"] == "kakan")
        self.assertEqual(kan["pai"], "5m")
        self.assertEqual(kan["consumed"], ["5mr", "5m", "5m"])
        self.assertEqual([x["type"] for x in events[-4:]], ["kakan", "tsumo", "dahai", "dora"])
        events = actions({0: ([15, 44], ["151515a51", 60])}, doras=[21, 22])
        self.assertEqual([x["type"] for x in events], ["tsumo", "ankan", "dora", "tsumo", "dahai"])

    def test_chi_reach_and_ron(self):
        events = actions({0: ([13], ["r60"]), 1: (["c131415"], [47])})
        self.assertEqual([x["type"] for x in events],
                         ["tsumo", "reach", "dahai", "reach_accepted", "chi", "dahai"])
        events = actions({0: ([13], ["r60"])}, result=["和了", [-1000, 1000, 0, 0], [1, 0, 1]])
        self.assertEqual([x["type"] for x in events], ["tsumo", "reach", "dahai"])

    def test_last_hand_riichi_stick_is_paid_once(self):
        for deltas in ([0, -2000, 3000, 0], [-1000, -2000, 3000, 0]):
            result = ["和了", deltas, [2, 1, 2]]
            game = replay({0: ([11], ["r60"]), 1: ([12], [60])}, result=result)
            self.assertEqual(game["final_scores"], [24000, 23000, 28000, 25000])

    def test_source_seat_scores_and_invalid_tiles(self):
        for scale in [1, 100]:
            game = replay({0: ([11], [60])}, title=["天凤"],
                          sc=[420*scale, 22.1, 330*scale, 8.1, 140*scale, -5.0, 110*scale, -25.2],
                          dojo_majsoul={"uuid": "local-test", "seat": 2, "room": "雀魂四麻"})
            self.assertEqual((game["source"], game["room"], game["pov_seat"]), ("雀魂", "雀魂四麻", 2))
            self.assertEqual(game["final_scores"], [42000, 33000, 14000, 11000])
        self.assertEqual(replay({0: ([11], [60])})["source"], "天凤")
        with self.assertRaises(ValueError):
            replay({0: ([11], [0])})
        with self.assertRaises(ValueError):
            replay({0: ([11], [60])}, name=["A", "B", "C"])


if __name__ == "__main__":
    unittest.main()

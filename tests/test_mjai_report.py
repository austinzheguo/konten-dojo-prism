"""Offline import checks using synthetic reports only."""
import html
import io
import json
import unittest
import urllib.error
from unittest.mock import patch

import mjai_report as report


BASE = "https://mjai.ekyu.moe"
PATH = "/report/test_0123-abcd.json"
LINK = BASE + "/killerducky/?data=" + PATH


def hand(index):
    row = [[index, 0, 0], [25000] * 4, [18], []]
    for seat in range(4):
        row.extend([[11, 12, 13, 14, 15, 17, 19, 21, 22, 23, 24, 31, 32],
                    [41] if not seat else [], [60] if not seat else []])
    row.append(["流局", [0] * 4])
    return {"name": ["A&B", "B", "C", "D"], "log": [row], "rule": {"aka": 1},
            "dojo_majsoul": {"seat": 3}}


def encode(parts, seat=0):
    return json.dumps({"split_logs": parts, "player_id": seat,
                       "review": {"rating": 1.0}}).encode()


class ReportImportTests(unittest.TestCase):
    def test_canonical(self):
        self.assertEqual(report.parse_report_url(LINK), BASE + PATH)
        encoded = BASE + "/killerducky/index.html?hand=1&data=%2Freport%2Ftest_0123-abcd.json&ply=9"
        self.assertEqual(report.parse_report_url(encoded), BASE + PATH)
        self.assertEqual(report.parse_report_url(BASE + PATH + "?test=1"), BASE + PATH)
        legacy = BASE + "/report/ab12.html"
        self.assertEqual(report.parse_report_url(legacy + "#kyoku-1-0"), legacy)

    def test_other_hosts_paths_and_duplicate_data_are_never_fetched(self):
        for url in (BASE + "/", BASE + ".example" + PATH, BASE + ":444" + PATH,
                    BASE + "@example.com" + PATH, LINK + "&data=" + PATH,
                    BASE + "/killerducky/?data=https://example.com" + PATH,
                    LINK.replace("test_", "%2E%2E%2F"), LINK.replace("/report/", "//report/"),
                    LINK.replace("https", "http"), BASE + "/report/foo.json\r\ntext"):
            with self.subTest(url=url), patch("urllib.request.build_opener") as opener:
                with self.assertRaises(ValueError):
                    report.fetch_report(url)
                opener.assert_not_called()

    def test_killerducky_split_logs(self):
        last = hand(1)
        last["sc"] = [250, 0.0] * 4
        data = report.extract_report(b"\xef\xbb\xbf" + encode([hand(0), last], 0))
        self.assertEqual(set(data), {"log", "name", "sc", "rule", "_target_actor"})
        self.assertEqual(data["_target_actor"], 0)
        self.assertEqual(data["name"][0], "A&B")
        self.assertEqual(data["sc"], last["sc"])
        self.assertEqual([h[0][0] for h in data["log"]], [0, 1])

    def test_uses_only_original_game_id_from_report(self):
        uid = "241201-01234567-1111-2222-3333-0123456789ab"
        raw = json.dumps({"log_id": uid + "_a1234", "split_logs": [hand(0)]}).encode()
        self.assertEqual(report.extract_report(raw)["_ms_uuid"], uid)
        self.assertNotIn("_ms_uuid", report.extract_report(raw.replace(uid.encode(), b"invalid")))

    def test_classic_textareas_and_seat(self):
        page = '<html><script>throw Error("<textarea>ignored</textarea>")</script>'
        for index in range(2):
            part = html.escape(json.dumps(hand(index)))
            page += '<iframe src="https://tenhou.net/5/?tw=2#json=' + part + '"></iframe>'
            page += '<textarea readonly rows="5">' + part + '</textarea>'
        with patch("urllib.request.build_opener") as opener:
            data = report.extract_report((page + "</html>").encode())
            opener.assert_not_called()
        self.assertEqual(data["_target_actor"], 2)
        self.assertEqual(data["name"][0], "A&B")
        self.assertEqual(len(data["log"]), 2)

    def test_missing_or_invalid_data(self):
        short = hand(0)
        short["log"][0][4].pop()
        inconsistent = hand(1)
        inconsistent["name"][0] = "E"
        for payload in (b"", b"[]", b"\xff", b"{", b'<script src="remote"></script>',
                        b"<textarea>{", b"<textarea>invalid</textarea>", encode([]),
                        encode([hand(0)], True), encode([hand(0)], 4), encode([short]),
                        encode([hand(0), inconsistent]), encode([hand(0)] * 101)):
            with self.assertRaises(ValueError):
                report.extract_report(payload)

    @patch("urllib.request.build_opener")
    def test_fetch_once_no_redirects_or_extra_query(self, builder):
        builder.return_value.open.return_value = io.BytesIO(encode([hand(0)], 3))
        self.assertEqual(report.fetch_report(LINK + "&ply=2")["_target_actor"], 3)
        request = builder.return_value.open.call_args.args[0]
        self.assertEqual(request.full_url, BASE + PATH)
        self.assertEqual(request.get_method(), "GET")
        self.assertIsNone(builder.call_args.args[0]().redirect_request(
            request, None, 302, "", {}, "https://example.com/"))
        builder.return_value.open.assert_called_once()

    @patch("urllib.request.build_opener")
    def test_failures_are_bounded_and_redacted(self, builder):
        for code in (301, 404, 429, 503):
            builder.return_value.open.side_effect = urllib.error.HTTPError(
                BASE + PATH, code, PATH, {}, io.BytesIO())
            with self.assertRaises(ValueError) as error:
                report.fetch_report(LINK)
            self.assertNotIn("test_0123", str(error.exception))
        builder.return_value.open.side_effect = None
        builder.return_value.open.return_value = io.BytesIO(b" " * 32)
        with patch.object(report, "_LIMIT", 16), self.assertRaisesRegex(ValueError, "超过"):
            report.fetch_report(LINK)


if __name__ == "__main__":
    unittest.main()

"""Offline route, fetch and archive checks. No real replays, network or model."""
import io
import json
import threading
import unittest
import urllib.error
from collections import OrderedDict
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import majsoul_fetch
import paipu_store as store
import server


GAME = "240101-00000000-1111-2222-3333-444444444444"
LINK = "https://game.maj-soul.com/1/?paipu=" + GAME + "_a123"
REPORT = "https://mjai.ekyu.moe/report/local-test.json"
TOKEN = "rq_" + "x" * 20


def record():
    row = [[0, 0, 0], [25000] * 4, [18], []]
    for seat in range(4):
        row.extend([[11, 12, 13, 14, 15, 17, 19, 21, 22, 23, 24, 31, 32],
                    [41] if not seat else [], [60] if not seat else []])
    row.append(["流局", [0] * 4])
    return {"name": list("ABCD"), "log": [row], "rule": {"disp": "四人南"},
            "_target_actor": 2, "private_metadata": "discard_this"}


def response(obj):
    return io.BytesIO(json.dumps(obj).encode())


def score(game, model):
    return {"seats": [{"seat": i, "name": n, "rank": i + 1, "overall_play": 80}
                      for i, n in enumerate(game["players"])],
            "room": game["room"], "pov_seat": game["pov_seat"], "model_tag": "offline"}


class PaipuImportTests(unittest.TestCase):
    def setUp(self):
        folder = Path(self.enterContext(TemporaryDirectory()))
        self.enterContext(patch.multiple(
            store, REPLAYS_DIR=folder, INDEX_PATH=folder / "index.json",
            SUBDIRS={key: folder / key for key in store.SUBDIRS}))
        self.enterContext(patch.multiple(server, _paipu_cache=OrderedDict(),
                                          _remote_import_lock=threading.Lock()))
        self.enterContext(patch("socket.create_connection", side_effect=AssertionError("network")))
        self.enterContext(patch("majsoul_fetch.time.sleep"))
        self.builder = self.enterContext(patch("urllib.request.build_opener"))
        self.open = self.builder.return_value.open
        self.open.side_effect = AssertionError("unexpected fetch")
        self.enterContext(patch.object(server, "get_puzzle_bank"))
        self.enterContext(patch.object(server.PrismModel, "get"))
        self.score = self.enterContext(patch.object(server, "evaluate_all_seats", side_effect=score))

    def test_default_provider_only_normalizes_and_checks_local(self):
        req = server.ImportPaipuUrlReq(url="“雀魂牌谱：" + LINK.replace(":", r"\:") + "&unused=ignore”")
        self.assertEqual(req.provider, "local")
        result = server.api_paipu_import_url(req)
        self.assertTrue(result["needs_provider"])
        self.assertEqual(result["web_url"], LINK)
        with self.assertRaises(server.HTTPException) as err:
            server._import_remote_replay(REPORT, "local")
        self.assertEqual(err.exception.status_code, 400)
        self.open.assert_not_called()
        self.score.assert_not_called()

    def test_studio_then_cache_preserves_original(self):
        self.open.side_effect = [
            response({"status": "queued", "request_id": "test_1", "request_token": TOKEN}),
            response({"status": "ready"}), response(record())]
        result = server._import_remote_replay(LINK, "studio")
        self.assertFalse(result["cached"])
        entry = result["entry"]
        self.assertEqual(entry["ms_uuid"], GAME)
        self.assertEqual(entry["pov_seat"], 2)
        self.assertIn("半庄", entry["room"])
        before = store.load_entry_bytes(entry["id"])
        index = store.INDEX_PATH.read_bytes()
        self.assertNotIn(b"discard_this", before[1])
        self.assertNotIn(TOKEN.encode(), before[1] + index)
        self.assertEqual(json.loads(before[1])["dojo_majsoul"]["uuid"], GAME)
        requests = [call.args[0] for call in self.open.call_args_list]
        self.assertEqual([r.full_url for r in requests], [majsoul_fetch.SERVICE + path for path in
                         ("/desktop/requests", "/requests/test_1", "/requests/test_1/result")])
        self.assertEqual(json.loads(requests[0].data), {"share_url": LINK})
        self.assertIsNone(requests[0].get_header("Authorization"))
        self.assertEqual(requests[2].get_header("Authorization"), "Request " + TOKEN)
        for provider in ("local", "studio"):
            cached = server._import_remote_replay(LINK.replace("_a123", "_a456"), provider)
            self.assertTrue(cached["cached"])
            self.assertEqual(cached["entry"], entry)
        self.assertTrue(server._archive_import({"log": []}, GAME, "studio")["cached"])
        self.assertEqual(store.load_entry_bytes(entry["id"]), before)
        self.assertEqual(store.INDEX_PATH.read_bytes(), index)
        self.assertEqual(self.open.call_count, 3)
        self.score.assert_called_once()

    def test_report_uses_log_digest_and_local_scoring(self):
        self.open.side_effect = [response({"player_id": 1, "split_logs": [record()],
                                           "review": {"rating": 99}})]
        imported = server._import_remote_replay(REPORT, "report")
        entry = imported["entry"]
        self.assertEqual(entry["pov_seat"], 1)
        self.assertEqual(entry["overall_play"], 80)
        self.assertTrue(entry["ms_uuid"].startswith("review-"))
        _, raw = store.load_entry_bytes(entry["id"])
        self.assertNotIn(b"local-test", raw + store.INDEX_PATH.read_bytes())
        self.assertNotIn(b"rating", raw)
        cached = server._archive_import(record())
        self.assertTrue(cached["cached"])
        self.assertEqual(cached["entry"], entry)
        self.score.assert_called_once()
        self.open.assert_called_once()

    def test_explicit_report_association_is_local_and_preserves_both_keys(self):
        entry = server._archive_import(record())["entry"]
        raw = store.load_entry_bytes(entry["id"])[1]
        req = server.AssociateReportReq(entry_id=entry["id"], url=LINK)
        updated = server.api_associate_report(req)["entry"]
        self.assertEqual(updated["report_key"], entry["ms_uuid"])
        self.assertEqual(updated["ms_uuid"], GAME)
        self.assertEqual(store.load_entry_bytes(entry["id"])[1], raw)
        self.assertEqual(server._import_remote_replay(LINK, "studio")["entry"], updated)
        self.assertEqual(server._archive_import(record())["entry"], updated)
        other = record()
        other["log"][0][0][1] = 1
        another = server._archive_import(other)["entry"]
        with self.assertRaises(server.HTTPException):
            server.api_associate_report(server.AssociateReportReq(entry_id=another["id"], url=LINK))
        self.open.assert_not_called()

    def test_reject_foreign_hosts_and_redirects(self):
        for url in (LINK.replace(".com/", ".com.invalid/"),
                    LINK.replace(".com/", ".com@invalid.example/"),
                    "https://mjai.ekyu.moe/killerducky/?data=https://example.invalid/a.json"):
            with self.assertRaises(server.HTTPException) as err:
                server._import_remote_replay(url, "studio")
            self.assertEqual(err.exception.status_code, 400)
        self.open.assert_not_called()
        for link, provider in ((LINK, "studio"), (REPORT, "report")):
            self.open.reset_mock()
            self.open.side_effect = urllib.error.HTTPError(
                link, 302, "redirect", {"Location": "https://example.invalid/"}, io.BytesIO())
            with self.assertRaises(server.HTTPException):
                server._import_remote_replay(link, provider)
            self.open.assert_called_once()
            handler = self.builder.call_args.args[0]()
            self.assertIsNone(handler.redirect_request(
                self.open.call_args.args[0], None, 302, "", {}, "https://example.invalid/"))
            self.assertFalse(server._remote_import_lock.locked())
        self.score.assert_not_called()

    def test_rate_limit_and_bad_data_do_not_archive_or_leak(self):
        self.open.side_effect = [
            response({"status": "failed", "error": {"code": "540", "details": TOKEN}}),
            response({"status": "failed", "error": {"code": "QUOTA_EXCEEDED"}}),
            response({"status": "ready", "request_id": "../other", "request_token": TOKEN}),
            io.BytesIO(b"<html>")]
        for expected in (502, 429, 502, 502):
            with self.assertRaises(server.HTTPException) as err:
                server._import_remote_replay(LINK, "studio")
            self.assertEqual(err.exception.status_code, expected)
            self.assertNotIn(TOKEN, err.exception.detail)
            self.assertFalse(server._remote_import_lock.locked())
        self.assertEqual(store.list_entries(), [])
        self.score.assert_not_called()

    def test_mapping_invalid_log_and_write_failure(self):
        broken = record()
        broken["log"][0][5] = []
        with self.assertRaises(server.HTTPException) as err:
            server._archive_import(broken)
        self.assertEqual(err.exception.status_code, 400)
        self.score.assert_not_called()
        with patch.object(store, "archive_majsoul", side_effect=OSError("test")), patch("builtins.print"):
            with self.assertRaises(server.HTTPException) as err:
                server._archive_import(record())
        self.assertEqual(err.exception.status_code, 500)
        self.assertEqual(store.list_entries(), [])

    def test_concurrent_fetch_rejected(self):
        with server._remote_import_lock, self.assertRaises(server.HTTPException) as err:
            server._import_remote_replay(LINK, "studio")
        self.assertEqual(err.exception.status_code, 409)
        self.open.assert_not_called()


if __name__ == "__main__":
    unittest.main()

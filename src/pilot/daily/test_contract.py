"""Offline contracts for crash recovery, revocation and trustworthy cache hits."""
import json
from pathlib import Path
import sqlite3
import tempfile
import unittest

import controller as c


class ReceiptTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        c.home = Path(temp.name).resolve()
        c.workspace = c.home / "desk"
        (c.workspace / "成品").mkdir(parents=True)
        c.db = sqlite3.connect(":memory:", isolation_level=None)
        self.addCleanup(c.db.close)
        c.db.execute("create table jobs(id text primary key,data text not null)")
        self.key = "1" * 32
        self.job = dict(id=self.key, snapshot="a" * 64, variant="original", mode="test")
        self.job["outputs"] = {"file.png": c.sha(b"ok")}
        self.dest = c.workspace / "成品" / self.key

    def test_lost_acknowledgement_cannot_become_runnable(self):
        self.job["proof"] = "2" * 64
        c.save(self.job, "sending")
        observed = c.reconcile(c.lookup(self.key), {"record": None})
        self.assertEqual(observed["phase"], "unknown")
        self.assertEqual(c.lookup(self.key)["proof"], "2" * 64)
        self.assertTrue(c.show(c.lookup(self.key))["action"])
        foreign = dict(self.job, proof="3" * 64, empty=True, starts=1)
        with self.assertRaisesRegex(ValueError, "identity"):
            c.reconcile(c.lookup(self.key), {"record": foreign})
        self.assertEqual(c.lookup(self.key)["phase"], "unknown")

    def test_crash_after_rename_reuses_original_receipt(self):
        # Final files exist but success has not yet been committed to SQLite.
        self.dest.mkdir()
        (self.dest / "file.png").write_bytes(b"ok")
        receipt = self.dest / "receipt.json"
        receipt.write_bytes(c.manifest(self.job))
        (self.dest / "SHA256SUMS").write_bytes(c.sums(self.job))
        c.save(self.job, "collecting")
        self.assertEqual(c.reconcile(c.lookup(self.key))["phase"], "success")
        forged = json.loads(receipt.read_bytes())
        forged["variant"] = "contrast"
        receipt.write_text(json.dumps(forged))
        with self.assertRaisesRegex(ValueError, "receipt changed"):
            c.show(c.lookup(self.key), True)

    def test_revoked_binding_blocks_even_a_valid_request(self):
        (c.home / "disabled").touch()
        with self.assertRaisesRegex(ValueError, "closed"):
            c.submit("preview", "original")
        self.assertIsNone(c.lookup())

    def test_missing_decoder_never_changes_target(self):
        local = {"qt", "iconutil", "source", "ffmpeg", "ffprobe"}
        peer = {"ffmpeg", "bwrap", "systemd-run"}
        self.assertEqual(c.schedule("build", local, set()), {"build": "Mac"})
        self.assertEqual(c.schedule("test", local, peer), {"build": "Mac", "test": "WSL"})
        with self.assertRaisesRegex(ValueError, "no verified host"):
            c.schedule("preview", local, peer)


if __name__ == "__main__":
    unittest.main()

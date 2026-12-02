"""Offline acceptance for the measurement preflight; no timing assertions."""
import json
import os
from pathlib import Path
import shlex
import subprocess
import sys
import tempfile
import unittest


HERE = Path(__file__).resolve().parent
HELP_SHA256 = "63ac9e24f850994f8a652353384aa147e6ea52b7dda455ffd741bff8e9fc29f0"


@unittest.skipUnless(os.name == "posix", "POSIX executable stand-ins")
class BenchmarkPreflight(unittest.TestCase):
    def replay(self, *, empty=False, wrong_bun=False, alias=None):
        with tempfile.TemporaryDirectory() as root:
            scratch = Path(root)
            stdout = (
                ":\n" if empty else f"cat {shlex.quote(str(HERE / 'src/help.txt'))}\n"
            )
            for name in ("node", "bun", "native", "other-bun"):
                executable = scratch / name
                executable.write_text("#!/bin/sh\n" + stdout, encoding="utf-8")
                executable.chmod(0o700)
            if alias:
                node = scratch / "node"
                node.unlink()
                if alias == "symlink":
                    node.symlink_to(scratch / "bun")
                else:
                    os.link(scratch / "bun", node)
            packaged = scratch / "pkg"
            packaged.mkdir()
            return subprocess.run(
                [sys.executable, str(HERE / "benchmark.py"),
                 "--node", str(scratch / "node"),
                 "--bun", str(scratch / ("other-bun" if wrong_bun else "bun")),
                 "--native", str(scratch / "native"),
                 "--packaged", str(packaged), "--n", "20"],
                capture_output=True, text=True, timeout=10,
            )

    def test_exact_help_emits_digest(self):
        result = self.replay()
        self.assertEqual(result.returncode, 0, result.stderr)
        report = json.loads(result.stdout)
        self.assertEqual(report["help_sha256"], HELP_SHA256)
        self.assertEqual(report["help_bytes"], 3251)

    def test_agreeing_empty_outputs_are_not_parity(self):
        result = self.replay(empty=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(result.stdout, "")
        self.assertIn("help differs from the pinned snapshot", result.stderr)

    def test_direct_and_wrapped_bun_cannot_be_different(self):
        result = self.replay(wrong_bun=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(result.stdout, "")
        self.assertIn("wrapper PATH does not resolve", result.stderr)

    def test_node_and_bun_must_not_be_the_same_executable(self):
        for alias in ("symlink", "hardlink"):
            with self.subTest(alias=alias):
                result = self.replay(alias=alias)
                self.assertEqual(result.returncode, 2, result.stderr)
                self.assertEqual(result.stdout, "")
                self.assertIn("--node and --bun must name different executables", result.stderr)


if __name__ == "__main__":
    unittest.main()

"""Offline acceptance for the measurement preflight; no timing assertions."""
from collections import Counter
import hashlib
from decimal import Decimal
import json
import os
from pathlib import Path
import shlex
import subprocess
import sys
import tempfile
import unittest

import benchmark


HERE = Path(__file__).resolve().parent
HELP_SHA256 = "63ac9e24f850994f8a652353384aa147e6ea52b7dda455ffd741bff8e9fc29f0"


@unittest.skipUnless(os.name == "posix", "POSIX executable stand-ins")
class BenchmarkPreflight(unittest.TestCase):
    def replay(self, *, empty=False, wrong_bun=False, alias=None, alias_pair=("node", "bun"), variant="a", missing_entry=False, mutate=False, help_module=None, mutate_help_module=False, branding=None, mutate_branding=False, record_order=False, round_samples=False, installed=None, change_receipt_input=None, tsconfig='{"compilerOptions": {}}\n'):
        with tempfile.TemporaryDirectory() as root:
            scratch = Path(root)
            packaged = scratch / "pkg"
            helper = packaged / "src" / "cli-help.ts"
            brand = packaged / "src/lib/neura/branding.ts"
            order_log = scratch / "order.log"
            runner = HERE / "benchmark.py"
            reference = scratch / "expected-help.txt"
            reference.write_bytes((HERE / "src/help.txt").read_bytes())
            if change_receipt_input in {"benchmark_harness", "help_snapshot"}:
                # Change only isolated fixture inputs. The four arms still
                # produce the original bytes from an independent reference.
                isolated = scratch / "isolated-harness"
                (isolated / "src").mkdir(parents=True)
                runner = isolated / "benchmark.py"
                runner.write_bytes((HERE / "benchmark.py").read_bytes())
                (isolated / "src/help.txt").write_bytes(reference.read_bytes())
            stdout = ":\n" if empty else f"cat {shlex.quote(str(reference))}\n"
            for name in ("node", "bun", "native", "other-bun"):
                executable = scratch / name
                body = "#!/bin/sh\n" + stdout + (f"# native {variant}\n" if name == "native" else "")
                if record_order:
                    label = {"node": "wrapper", "native": "native", "other-bun": "other"}.get(name)
                    record = (
                        f'printf "%s\\n" {label}' if label else
                        'case "$1" in *help-control.ts) echo light;; *) echo direct;; esac'
                    )
                    body += f'{{ {record}; }} >> {shlex.quote(str(order_log))}\n'
                if name == "native" and mutate:
                    body += 'printf "# changed\\n" >> "$0"\n'
                if name == "native" and change_receipt_input in {"benchmark_harness", "help_snapshot"}:
                    target = runner if change_receipt_input == "benchmark_harness" else runner.parent / "src/help.txt"
                    body += f'printf "# changed\\n" >> {shlex.quote(str(target))}\n'
                if name == "bun" and change_receipt_input == "bun_control_script":
                    body += 'case "$1" in *help-control.ts) printf "// changed\\n" >> "$1";; esac\n'
                if name == "native" and change_receipt_input == "typescript_config":
                    body += f'printf " \\n" >> {shlex.quote(str(packaged / "tsconfig.json"))}\n'
                if name == "native" and mutate_help_module:
                    body += f'printf "# changed\\n" >> {shlex.quote(str(helper))}\n'
                if name == "native" and mutate_branding:
                    body += f'printf "# changed\\n" >> {shlex.quote(str(brand))}\n'
                executable.write_text(body, encoding="utf-8")
                executable.chmod(0o700)
            if alias and alias != "direct":
                link, original = (scratch / name for name in alias_pair)
                link.unlink()
                if alias == "symlink":
                    link.symlink_to(original)
                elif alias == "hardlink":
                    os.link(original, link)
                else:
                    raise AssertionError("unknown fixture alias")
            packaged.mkdir()
            for path, source in {
                "package.json": '{"version": "0.1.2"}\n',
                "tsconfig.json": tsconfig,
                "bin/neura.js": "// same launcher\n",
                "src/cli.ts": f"// dispatch {variant}\n",
            }.items():
                if source is None or (missing_entry and path == "src/cli.ts"):
                    continue
                file = packaged / path
                file.parent.mkdir(parents=True, exist_ok=True)
                file.write_text(source, encoding="utf-8")
            if help_module is not None:
                helper.write_text(help_module, encoding="utf-8")
            if branding is not None:
                brand.parent.mkdir(parents=True)
                brand.write_text(branding, encoding="utf-8")
            if installed is not None:
                installed_bin = scratch / ".bin/neura"
                installed_bin.parent.mkdir()
                launcher = packaged / "bin/neura.js"
                if installed != "wrong_shebang":
                    launcher.write_text("#!/usr/bin/env node\n// launcher\n", encoding="utf-8")
                if installed != "non_executable":
                    launcher.chmod(0o700)
                if installed == "wrong_path":
                    installed_bin.symlink_to(scratch / "native")
                elif installed != "missing":
                    installed_bin.symlink_to(launcher)
            result = subprocess.run(
                [sys.executable, str(runner),
                 "--node", str(scratch / "node"),
                 "--bun", str(scratch / ("other-bun" if wrong_bun else "bun")),
                 "--native", str(scratch / ("native" if alias != "direct" else alias_pair[1])),
                 "--packaged", str(packaged), "--n", "20",
                 *(["--include-round-samples"] if round_samples else []),
                 *(["--installed-bin", str(installed_bin)] if installed is not None else [])],
                capture_output=True, text=True, timeout=10,
            )

            if record_order:
                return result, order_log.read_text(encoding="utf-8").splitlines()
            return result

    def test_installed_symlink_is_launched_via_env_node(self):
        result, observed = self.replay(installed="valid", record_order=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout)["npm_wrapper_launch"], "installed_npm_bin")
        self.assertEqual(observed.count("wrapper"), 25)
        legacy = self.replay()
        self.assertEqual(json.loads(legacy.stdout)["npm_wrapper_launch"], "explicit_node_launcher")

    def test_installed_symlink_cannot_hide_a_broken_or_different_entry(self):
        for fixture, reason in (("missing", "must be an installed"),
                                ("wrong_path", "must target this package"),
                                ("non_executable", "must target this package"),
                                ("wrong_shebang", "pinned PATH Node shebang")):
            with self.subTest(fixture=fixture):
                result = self.replay(installed=fixture)
                self.assertEqual(result.returncode, 2, result.stderr)
                self.assertEqual(result.stdout, "")
                self.assertIn(reason, result.stderr)

    def test_actual_cli_runs_each_arm_once_per_measured_round(self):
        result, recorded = self.replay(record_order=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(len(recorded), 20 + 20 * 4)
        measured = recorded[20:]  # Four arms, five warmups each.
        for i in range(0, len(measured), 4):
            self.assertEqual(set(measured[i:i + 4]), {"wrapper", "direct", "light", "native"})

    def test_actual_cli_interleaves_but_does_not_measure_warmups(self):
        result, recorded = self.replay(record_order=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        names = ("wrapper", "direct", "light", "native")
        self.assertEqual(recorded[:20], list(benchmark.measurement_order(names, 5, seed=69)))
        self.assertEqual(recorded[20:], list(benchmark.measurement_order(names, 20, seed=68)))
        report = json.loads(result.stdout)
        self.assertEqual(report["warmup_schedule"],
                         {"algorithm": "balanced-four-arm-v1", "seed": 69, "rounds_per_case": 5})
        self.assertEqual(report["runs_per_case"], 20)
        paired = report["paired_against_rust_native"]
        self.assertEqual(set(paired), {"npm-wrapper", "bun-direct", "bun-lightweight-control"})
        for comparison in paired.values():
            self.assertEqual(comparison["pairs"], 20)
            self.assertEqual(sum(comparison[k] for k in (
                "rust_faster_rounds", "tie_rounds", "rust_slower_rounds")), 20)

    def test_opt_in_round_samples_reproduce_summary_and_observed_order(self):
        result, actual_order = self.replay(round_samples=True, record_order=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        report = json.loads(result.stdout)
        rounds = report["round_samples"]
        self.assertEqual(len(rounds), 20)
        labels = {"npm-wrapper": "wrapper", "bun-direct": "direct",
                  "bun-lightweight-control": "light", "rust-native": "native"}
        observed = []
        samples = {name: [] for name in labels}
        for round_sample in rounds:
            self.assertEqual({entry["arm"] for entry in round_sample}, set(labels))
            self.assertEqual(len(round_sample), 4)
            for entry in round_sample:
                observed.append(labels[entry["arm"]])
                self.assertGreaterEqual(entry["elapsed_ms"], 0)
                samples[entry["arm"]].append(entry["elapsed_ms"])
        self.assertEqual(observed, actual_order[20:])
        for name, comparison in report["paired_against_rust_native"].items():
            deltas = [a - b for a, b in zip(samples[name], samples["rust-native"])]
            ordered = sorted(deltas)
            self.assertEqual(comparison["p50_delta_ms"], round((ordered[9] + ordered[10]) / 2, 2))
            self.assertEqual(comparison["p95_delta_ms"], round(ordered[18], 2))
            self.assertEqual(comparison["rust_faster_rounds"], sum(d > 0 for d in deltas))
            self.assertEqual(comparison["tie_rounds"], sum(d == 0 for d in deltas))
            self.assertEqual(comparison["rust_slower_rounds"], sum(d < 0 for d in deltas))
        default = self.replay()
        self.assertEqual(default.returncode, 0, default.stderr)
        gate = report["single_run_short_command_p95_vs_rust"]
        self.assertEqual(set(gate), {"bun-direct", "npm-wrapper"})
        for label, row in gate.items():
            base, native = (sorted(samples[k])[18] for k in (label, "rust-native"))
            self.assertEqual((row["baseline_p95_ms"], row["rust_p95_ms"]), (base, native))
            meets = Decimal(str(native)) * 100 <= Decimal(str(base)) * 70
            self.assertEqual(row["status"], "meets_single_run_target" if meets else "below_single_run_target")
        self.assertNotIn("round_samples", json.loads(default.stdout))

    def test_opt_in_round_samples_do_not_leak_failed_receipt(self):
        result = self.replay(round_samples=True, mutate=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(result.stdout, "")
        self.assertIn("benchmark inputs changed", result.stderr)

    def test_paired_effect_uses_chronological_pairs_not_two_marginal_medians(self):
        actual = benchmark.paired_summary([10, 11, 100, 4], [1, 90, 91, 4])
        self.assertEqual(actual, {"pairs": 4, "p50_delta_ms": 4.5, "p95_delta_ms": 9,
                                  "rust_faster_rounds": 2, "tie_rounds": 1, "rust_slower_rounds": 1})
        for lhs, rhs in (([], []), ([1], [1, 2])):
            with self.subTest(lhs=lhs, rhs=rhs), self.assertRaises(ValueError):
                benchmark.paired_summary(lhs, rhs)

    def test_measurement_order_counterbalances_positions_and_previous_arm(self):
        names = ("wrapper", "direct", "light", "native")
        for invalid in (names[:3], names + ("fifth",), names[:3] + ("light",)):
            with self.assertRaises(ValueError):
                list(benchmark.measurement_order(invalid, 20))
        for size in (20, 21, 22, 23, 60, 300):
            with self.subTest(size=size):
                order = list(benchmark.measurement_order(names, size))
                self.assertEqual(order, list(benchmark.measurement_order(names, size)))
                self.assertEqual(len(order), size * 4)
                rounds = [order[i:i + 4] for i in range(0, len(order), 4)]
                self.assertTrue(all(set(row) == set(names) for row in rounds))
                self.assertEqual(Counter(order), dict.fromkeys(names, size))
                for position in range(4):
                    counts = Counter(row[position] for row in rounds)
                    self.assertLessEqual(max(counts.values()) - min(counts.values()), 1)
                for start in range(0, size - size % 4, 4):
                    block = rounds[start:start + 4]
                    expected = {(a, b): 1 for a in names for b in names if a != b}
                    self.assertEqual(Counter(pair for row in block for pair in zip(row, row[1:])), expected)

    def test_exact_help_emits_digest(self):
        result = self.replay()
        self.assertEqual(result.returncode, 0, result.stderr)
        report = json.loads(result.stdout)
        self.assertEqual(report["help_sha256"], HELP_SHA256)
        self.assertEqual(report["help_bytes"], 3251)
        self.assertEqual(report["measurement_schedule"],
                         {"algorithm": "balanced-four-arm-v1", "seed": 68})

    def test_same_help_and_version_can_have_different_measured_inputs(self):
        reports = {}
        for variant in ("a", "b"):
            result = self.replay(variant=variant)
            self.assertEqual(result.returncode, 0, result.stderr)
            reports[variant] = json.loads(result.stdout)
        for variant, report in reports.items():
            self.assertEqual(report["help_sha256"], HELP_SHA256)
            inputs = report["measured_input_sha256"]
            self.assertEqual(set(inputs), {"node_executable", "bun_executable", "native_executable",
                                           "npm_launcher", "typescript_entry", "package_manifest",
                                           "typescript_config",
                                           "benchmark_harness", "help_snapshot", "bun_control_script"})
            self.assertEqual(inputs["package_manifest"],
                             hashlib.sha256(b'{"version": "0.1.2"}\n').hexdigest())
            self.assertEqual(inputs["npm_launcher"],
                             hashlib.sha256(b"// same launcher\n").hexdigest())
            self.assertEqual(inputs["typescript_entry"],
                             hashlib.sha256(f"// dispatch {variant}\n".encode()).hexdigest())
        self.assertNotEqual(reports["a"]["measured_input_sha256"]["native_executable"],
                            reports["b"]["measured_input_sha256"]["native_executable"])

    def test_report_binds_the_harness_reference_and_executed_control(self):
        result = self.replay(round_samples=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        inputs = json.loads(result.stdout)["measured_input_sha256"]
        raw = (HERE / "src/help.txt").read_bytes()
        generated = ("process.stdout.write(" + json.dumps(raw.decode("utf-8")) + ");\n").encode("utf-8")
        self.assertEqual(inputs.get("benchmark_harness"), hashlib.sha256((HERE / "benchmark.py").read_bytes()).hexdigest())
        self.assertEqual(inputs.get("help_snapshot"), hashlib.sha256(raw).hexdigest())
        self.assertEqual(inputs.get("bun_control_script"), hashlib.sha256(generated).hexdigest())

    def test_harness_change_suppresses_receipt_even_with_equal_help(self):
        self.assert_unreported_input_change("benchmark_harness")

    def test_snapshot_change_suppresses_receipt_even_with_equal_help(self):
        self.assert_unreported_input_change("help_snapshot")

    def test_generated_control_change_suppresses_receipt_even_with_equal_help(self):
        self.assert_unreported_input_change("bun_control_script")

    def assert_unreported_input_change(self, key):
        result = self.replay(round_samples=True, change_receipt_input=key)
        self.assertEqual(result.returncode, 2, result.stderr)
        self.assertEqual(result.stdout, "")
        self.assertIn("benchmark inputs changed: " + key, result.stderr)

    def test_same_help_retains_distinct_typescript_config_digests(self):
        digests = []
        for config in ('{"compilerOptions":{"strict":true}}\n', '{"compilerOptions":{"strict":false}}\n'):
            result = self.replay(tsconfig=config)
            self.assertEqual(result.returncode, 0, result.stderr)
            report = json.loads(result.stdout)
            self.assertEqual(report["help_sha256"], HELP_SHA256)
            digest = report["measured_input_sha256"].get("typescript_config")
            self.assertEqual(digest, hashlib.sha256(config.encode()).hexdigest())
            digests.append(digest)
        self.assertNotEqual(*digests)

    def test_missing_typescript_config_produces_no_receipt(self):
        result = self.replay(tsconfig=None, round_samples=True)
        self.assertEqual(result.returncode, 2, result.stderr)
        self.assertEqual(result.stdout, "")
        self.assertIn("cannot fingerprint benchmark input typescript_config", result.stderr)

    def test_typescript_config_changed_during_sampling_produces_no_receipt(self):
        self.assert_unreported_input_change("typescript_config")

    def test_split_help_module_is_fingerprinted_only_when_present(self):
        for source in ("// split help build a\n", "// split help build b\n"):
            with self.subTest(source=source):
                result = self.replay(help_module=source)
                self.assertEqual(result.returncode, 0, result.stderr)
                report = json.loads(result.stdout)
                self.assertEqual(report["help_sha256"], HELP_SHA256)
                self.assertEqual(report["measured_input_sha256"]["typescript_help_module"],
                                 hashlib.sha256(source.encode()).hexdigest())

    def test_help_module_changed_during_sampling_produces_no_receipt(self):
        result = self.replay(help_module="// original helper\n", mutate_help_module=True)
        self.assertEqual(result.returncode, 2, result.stderr)
        self.assertEqual(result.stdout, "")
        self.assertIn("benchmark inputs changed: typescript_help_module", result.stderr)

    def test_same_output_retains_distinct_branding_digests(self):
        inputs = []
        for content in ("// branding a\n", "// branding b\n"):
            result = self.replay(help_module="// split helper\n", branding=content)
            self.assertEqual(result.returncode, 0, result.stderr)
            report = json.loads(result.stdout)
            self.assertEqual(report["help_sha256"], HELP_SHA256)
            digest = report["measured_input_sha256"].get("typescript_help_branding")
            self.assertEqual(digest, hashlib.sha256(content.encode()).hexdigest())
            inputs.append(digest)
        self.assertNotEqual(*inputs)

    def test_branding_changed_during_sampling_produces_no_receipt(self):
        result = self.replay(help_module="// split helper\n", branding="// original branding\n",
                             mutate_branding=True)
        self.assertEqual(result.returncode, 2, result.stderr)
        self.assertEqual(result.stdout, "")
        self.assertIn("benchmark inputs changed: typescript_help_branding", result.stderr)

    def test_missing_measured_entry_produces_no_receipt(self):
        result = self.replay(missing_entry=True)
        self.assertEqual(result.returncode, 2, result.stderr)
        self.assertEqual(result.stdout, "")
        self.assertIn("cannot fingerprint benchmark input typescript_entry", result.stderr)

    def test_input_changed_during_sampling_produces_no_receipt(self):
        result = self.replay(mutate=True)
        self.assertEqual(result.returncode, 2, result.stderr)
        self.assertEqual(result.stdout, "")
        self.assertIn("benchmark inputs changed: native_executable", result.stderr)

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

    def test_native_must_not_alias_node_or_bun(self):
        for runtime in ("node", "bun"):
            for alias in ("direct", "symlink", "hardlink"):
                with self.subTest(runtime=runtime, alias=alias):
                    result = self.replay(alias=alias, alias_pair=("native", runtime))
                    self.assertEqual(result.returncode, 2, result.stderr)
                    self.assertEqual(result.stdout, "")
                    self.assertIn(f"--{runtime} and --native must name different executables", result.stderr)


class ShortCommandP95(unittest.TestCase):
    def test_rounding_does_not_move_either_side_of_the_target(self):
        for native, status in (
                (.70012, "below_single_run_target"),
                (.7, "meets_single_run_target"),
                (.69962, "meets_single_run_target")):
            with self.subTest(native=native):
                self.assertEqual(round(native, 2), .70)
                row = benchmark.short_command_p95([1.] * 20, [native] * 20)
                self.assertEqual(row["status"], status)
                self.assertEqual(row["rust_p95_ms"], native)

    def test_pairwise_savings_do_not_replace_marginal_percentiles(self):
        baseline = [2.] * 18 + [3., 3.]
        native = [1.] * 18 + [4., 4.]
        self.assertGreater(benchmark.paired_summary(baseline, native)["p95_delta_ms"], 0)
        result = benchmark.short_command_p95(baseline, native)
        self.assertEqual((result["baseline_p95_ms"], result["rust_p95_ms"]), (3., 4.))
        self.assertEqual(result["status"], "below_single_run_target")

    def test_invalid_or_incomplete_samples_do_not_report_a_target_result(self):
        for baseline, native in (([], []), ([1., 2.], [1.]), ([0.], [0.]), ([1.], [-1.]),
                                 ([1., float("nan")], [.5, .5]), ([float("inf")], [.5])):
            with self.subTest(baseline=baseline, native=native):
                self.assertEqual(benchmark.short_command_p95(baseline, native), {"status": "unavailable"})


if __name__ == "__main__":
    unittest.main()

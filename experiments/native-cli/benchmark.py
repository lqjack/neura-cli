"""Measure fresh processes on one warmed host. Offline; no speed threshold."""
import argparse
import hashlib
import json
import math
import os
import pathlib
import platform
import random
import shutil
import statistics
import subprocess
import tempfile
import time
from decimal import Decimal


def fingerprint(path):
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


SCHEDULE_SEED = 68
WARMUP_SEED = 69
WARMUP_ROUNDS = 5
SCHEDULE_VERSION = "balanced-four-arm-v1"


def measurement_order(names, rounds, *, seed=SCHEDULE_SEED):
    """One of every arm per round, with balanced positions over four rounds."""
    rng = random.Random(seed)
    names = list(names)
    if len(names) != 4 or len(set(names)) != 4:
        raise ValueError("measurement schedule needs exactly four distinct arms")
    # Four-arm Williams design: each directed within-round adjacency appears
    # once per complete block, in addition to balancing the four positions.
    offsets = (0, 1, 3, 2)
    for start in range(0, rounds, 4):
        rng.shuffle(names)
        shifts = list(range(4))
        rng.shuffle(shifts)
        for shift in shifts[:min(4, rounds - start)]:
            yield from (names[(offset + shift) % 4] for offset in offsets)


def paired_summary(baseline, rust_native):
    """Compare one baseline and one native observation from each round."""
    if not baseline or len(baseline) != len(rust_native):
        raise ValueError("paired timing vectors must have the same nonzero length")
    deltas = [base - native for base, native in zip(baseline, rust_native, strict=True)]
    return {
        "pairs": len(deltas),
        "p50_delta_ms": round(statistics.median(deltas), 2),
        "p95_delta_ms": round(sorted(deltas)[math.ceil(.95 * len(deltas)) - 1], 2),
        "rust_faster_rounds": sum(delta > 0 for delta in deltas),
        "tie_rounds": sum(delta == 0 for delta in deltas),
        "rust_slower_rounds": sum(delta < 0 for delta in deltas),
    }


def marginal_p95(values):
    return sorted(values)[math.ceil(.95 * len(values)) - 1]


def short_command_p95(baseline, rust_native):
    """One matching run, not the multi-run/platform adoption decision."""
    unavailable = {"status": "unavailable"}
    if not baseline or len(baseline) != len(rust_native):
        return unavailable
    if any(not math.isfinite(value) or value < 0 for arm in (baseline, rust_native) for value in arm):
        return unavailable
    baseline_p95 = marginal_p95(baseline)
    if baseline_p95 <= 0:
        return unavailable
    rust_p95 = marginal_p95(rust_native)
    base_exact = Decimal(str(baseline_p95))
    native_exact = Decimal(str(rust_p95))
    meets_target = native_exact * 100 <= base_exact * 70
    return {
        "status": "meets_single_run_target" if meets_target else "below_single_run_target",
        "baseline_p95_ms": baseline_p95,
        "rust_p95_ms": rust_p95,
        "reduction_pct": float((1 - native_exact / base_exact) * 100),
        "target_reduction_pct": 30,
    }


def main():
    args = argparse.ArgumentParser(description=__doc__)
    for flag in ("node", "bun", "native", "packaged"):
        args.add_argument("--" + flag, required=True, type=pathlib.Path)
    args.add_argument("--installed-bin", type=pathlib.Path,
                      help="execute the POSIX installed npm .bin/neura link instead of invoking Node manually")
    args.add_argument("--n", default=60, type=int)
    args.add_argument("--include-round-samples", action="store_true",
                      help="include each measured round in execution order")
    cfg = args.parse_args()
    if not 20 <= cfg.n <= 300:
        args.error("--n must be 20–300")
    with tempfile.TemporaryDirectory() as home:
        node, bun, native, pkg = (getattr(cfg, field).resolve() for field in ("node", "bun", "native", "packaged"))
        light = pathlib.Path(home) / "help-control.ts"
        harness = pathlib.Path(__file__).resolve()
        snapshot = harness.parent / "src/help.txt"
        reference = snapshot.read_bytes()
        if not reference:
            args.error("pinned help snapshot is empty")
        control = ("process.stdout.write(" + json.dumps(reference.decode("utf-8")) + ");\n").encode("utf-8")
        light.write_bytes(control)
        reference_sha256 = hashlib.sha256(reference).hexdigest()
        commands = {
            "npm-wrapper": [node, pkg / "bin/neura.js", "help"],
            "bun-direct": [bun, pkg / "src/cli.ts", "help"],
            "bun-lightweight-control": [bun, light],
            "rust-native": [native, "help"],
        }
        env = {"HOME": home, "USERPROFILE": home, "PATH": os.pathsep.join([str(bun.parent), str(node.parent), os.defpath])}

        launch_mode = "explicit_node_launcher"
        installed_bin = cfg.installed_bin.absolute() if cfg.installed_bin is not None else None

        def installed_link():
            wrapped_node = shutil.which("node", path=env["PATH"])
            if wrapped_node is None or not node.samefile(wrapped_node):
                args.error("installed launcher PATH does not resolve node to the same file as --node")
            if not installed_bin.is_symlink():
                args.error("--installed-bin must be an installed .bin/neura symlink")
            try:
                link = os.readlink(installed_bin)
                target = installed_bin.resolve(strict=True)
                launcher = (pkg / "bin/neura.js").resolve(strict=True)
                with launcher.open("rb") as shebang:
                    uses_node = shebang.readline(256).rstrip(b"\r\n") == b"#!/usr/bin/env node"
            except (OSError, RuntimeError):
                args.error("cannot read installed .bin/neura or package launcher")
            if (installed_bin.name != "neura" or installed_bin.parent.name != ".bin"
                    or target != launcher or not launcher.is_file() or not os.access(launcher, os.X_OK)):
                args.error("installed .bin/neura must target this package's executable launcher")
            if not uses_node:
                args.error("installed launcher must use the pinned PATH Node shebang")
            return link

        if installed_bin is not None:
            link_before = installed_link()
            launch_mode = "installed_npm_bin"
            commands["npm-wrapper"] = [installed_bin, "help"]

        wrapped_bun = shutil.which("bun", path=env["PATH"])
        if wrapped_bun is None or not bun.samefile(wrapped_bun):
            args.error("wrapper PATH does not resolve bun to the same file as --bun")
        for left, left_path, right, right_path in (
            ("node", node, "bun", bun),
            ("node", node, "native", native),
            ("bun", bun, "native", native),
        ):
            if left_path.is_file() and right_path.is_file() and left_path.samefile(right_path):
                args.error(f"--{left} and --{right} must name different executables")

        input_paths = {
            "benchmark_harness": harness,
            "help_snapshot": snapshot,
            "bun_control_script": light,
            "node_executable": node,
            "bun_executable": bun,
            "native_executable": native,
            "npm_launcher": pkg / "bin/neura.js",
            "typescript_entry": pkg / "src/cli.ts",
            "package_manifest": pkg / "package.json",
            # Both historical and current packed Neura CLI layouts ship this file.
            "typescript_config": pkg / "tsconfig.json",
            # The split fast path imports this module; historical eager layouts lack it.
            "typescript_help_module": pkg / "src/cli-help.ts",
            "typescript_help_branding": pkg / "src/lib/neura/branding.ts",
        }

        def fingerprint_inputs():
            result = {}
            for name, path in input_paths.items():
                if name in {"typescript_help_module", "typescript_help_branding"} and not path.exists() and not path.is_symlink():
                    continue
                if not path.is_file():
                    args.error(f"cannot fingerprint benchmark input {name}: expected a regular file")
                try:
                    result[name] = fingerprint(path)
                except OSError:
                    args.error(f"cannot fingerprint benchmark input {name}: file is unreadable")
            return result

        measured_inputs = fingerprint_inputs()
        # Bind the reference and generated command to the exact bytes read
        # and written above, not just any file present at initial hashing.
        expected_input_sha256 = {
            "help_snapshot": reference_sha256,
            "bun_control_script": hashlib.sha256(control).hexdigest(),
        }
        for name, expected in expected_input_sha256.items():
            if measured_inputs[name] != expected:
                args.error(f"benchmark input changed before warm-up: {name}")

        def run(name):
            start = time.perf_counter()
            result = subprocess.run(commands[name], check=True, capture_output=True, cwd=home, env=env, timeout=10)
            elapsed = 1000 * (time.perf_counter() - start)
            if result.stderr:
                raise RuntimeError(f"{name}: stderr not empty")
            if result.stdout != reference:
                raise RuntimeError(f"{name}: help differs from the pinned snapshot")
            return elapsed

        for name in measurement_order(commands, WARMUP_ROUNDS, seed=WARMUP_SEED):
            run(name)
        samples = {name: [] for name in commands}
        round_samples = []
        for index, name in enumerate(measurement_order(commands, cfg.n)):
            elapsed = run(name)
            samples[name].append(elapsed)
            if cfg.include_round_samples:
                if index % len(commands) == 0:
                    round_samples.append([])
                round_samples[-1].append({"arm": name, "elapsed_ms": elapsed})
        if installed_bin is not None and installed_link() != link_before:
            args.error("installed .bin/neura changed during sampling")
        after = fingerprint_inputs()
        changed = [name for name in input_paths if measured_inputs.get(name) != after.get(name)]
        if changed:
            args.error("benchmark inputs changed: " + ", ".join(changed))
        # Every arm appends exactly once per measured round, so list position
        # identifies the matching round even when within-round order changes.
        paired = {name: paired_summary(values, samples["rust-native"])
                  for name, values in samples.items() if name != "rust-native"}
        report = {
            "platform": {"system": platform.system(), "machine": platform.machine()},
            "measured_input_sha256": measured_inputs,
            "npm_wrapper_launch": launch_mode,
            "measurement_schedule": {"algorithm": SCHEDULE_VERSION, "seed": SCHEDULE_SEED},
            "warmup_schedule": {"algorithm": SCHEDULE_VERSION, "seed": WARMUP_SEED,
                                "rounds_per_case": WARMUP_ROUNDS},
            "runs_per_case": cfg.n, "help_bytes": len(reference),
            "help_sha256": reference_sha256,
            "native_binary_bytes": native.stat().st_size,
            "paired_against_rust_native": paired,
            "single_run_short_command_p95_vs_rust": {
                name: short_command_p95(samples[name], samples["rust-native"])
                for name in ("npm-wrapper", "bun-direct")
            },
            "cases": {name: {"p50_ms": round(statistics.median(values), 2),
                             "p95_ms": round(marginal_p95(values), 2)}
                      for name, values in samples.items()},
        }
        if cfg.include_round_samples:
            report["round_samples"] = round_samples
        print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()

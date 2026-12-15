# Native help experiment

Decision: **measure a native slice before rewriting NeuraCLI**. This optional,
dependency-free Rust crate has a separate name, `neura-native-experiment`.
The default build implements only the exact command `help`. Other arguments return exit 2
and point the reader to the existing CLI; there is no automatic fallback or
dispatch. The public npm entry, workflows, auth, config, routing and publishing
are unchanged. The help bytes are the existing CLI snapshot, including
commands that are **not** available in this experiment.

## Optional package-version parity

The default, dependency-free Rust build still handles only positional `help`.
For a version-only experiment, the following check reads the repository's
`package.json` and the manifest beside the actual offline-installed npm bin:

```sh
node experiments/native-cli/version-parity.cjs /absolute/prefix/node_modules/.bin/neura
```

Use a disposable, scripts-disabled offline npm install from the matching
source tree with its lock-pinned dependencies. The wrapper requires both
package identities to agree, verifies the installed launcher's exit status,
stdout and stderr, then builds Rust with Cargo `--offline --locked` and
compares the exact same output. The wrapper derives the opt-in compile-time
line from the npm manifest (including its newline), not from the Rust crate
version or a checked-in duplicate. Without this input, `--version` still
exits 2. The temporary build does not replace any installed CLI. This wrapper
is a correctness gate, not a benchmark, production rollout or portability
receipt. Record the exact archive and host before interpreting other timings.

## Offline installed connector catalog contract

Use the repository's matching offline npm install and its pinned toolchain.
From the checkout, run this POSIX test with a disposable network-disabled environment:

```sh
NEURA_TEST_INSTALLED_BIN=/path/to/prefix/node_modules/.bin/neura \
NEURA_TEST_BUN=/path/to/bun node --test experiments/native-cli/test-installed-connector-list.cjs
```

The test uses an empty temporary HOME and then a synthetic local catalog. It
checks exit status, stdout and stderr for text and JSON modes. It does not
import a connector, read a user's configuration, or implement/timestamp Rust
`connector list`. This is a compatibility prerequisite, not a benchmark.

## Reproduce

- Use the standalone CLI commit
  `6b528dd36fd08ee1f084156c9edd5824aa891e02`. A local unpacked npm pack of that
  checkout, with its locked runtime dependencies installed, is the parity
  baseline. No registry publishing is required.
- Use Rust/Cargo 1.85.1 and run `cargo test --locked --offline` and
  `cargo build --release --locked --offline` from this directory. Tests clear
  environment and verify stdout bytes, exit status, and unsupported commands.
- Run:

```bash
python3 benchmark.py \
  --node /absolute/path/to/node --bun /absolute/path/to/bun \
  --native target/release/neura-native-experiment \
  --packaged /absolute/path/to/unpacked-local-cli --n 60
```

The harness requires every run to match the **3,251 stdout bytes in
`src/help.txt`**, not just the wrapper output, and reports that snapshot's
SHA-256. Use a Bun executable discoverable as `bun` in its own directory:
the clean wrapper PATH must resolve to the same file passed with `--bun`.
Run `python3 -m unittest -v test_benchmark.py` on POSIX to check these guardrails
with offline stand-ins (no timing assertions).

For an offline npm install on POSIX, use the installed package directory for
`--packaged` and add `--installed-bin PREFIX/node_modules/.bin/neura`. This
runs that symlink directly and checks its target, execution permission and
PATH-selected Node both before the workload and at readback (the wrapper PATH
is fixed). The receipt labels it `installed_npm_bin`; without the option it
labels the historical `explicit_node_launcher` control. A manual Node
invocation can pass even if the installed entry is missing or not executable.
This mode does not validate Windows command shims.

The portable report fingerprints the files supplied to the timed commands:
the Node, Bun and native executables, installed Node launcher and TypeScript
entry, the split TypeScript help module when present, and the package manifest.
New measurements interleave all four arms once per round. Each complete
four-round block counterbalances position and within-round immediate
precedence; a partial block differs by at most one position count per arm.
The receipt records the algorithm and seed. Five untimed warm-up rounds use
the same design with an independent seed, recorded separately. This limits
schedule imbalance;
it does not prove timing improvements or eliminate host noise. Historical
receipts below retain their original methods and values.

Hashes are captured before warm-up and checked again after sampling, outside
the timed windows. The Python receipt includes the benchmark script, checked-in
help snapshot and generated Bun control script alongside the existing selected
runtime/package hashes. Before warm-up, the snapshot and generated script hashes
must also match the exact bytes read and generated by the harness. Missing or
unreadable inputs and observed changes suppress the result even if every
command still returns the same help. The report also records the host OS and
machine architecture. Keep the checkout and install
immutable for the run; matching before/after hashes cannot rule out a
transient replacement. These are selected file fingerprints, not a digest of
the entire installation or verification of build provenance. The three executable
arguments must refer to different filesystem objects, including after resolving
symlinks and detecting hardlinks. Distinct files, even byte-for-byte copies,
can still be stand-ins or wrappers; this check cannot prove Rust build provenance.

For any new comparison, also retain the exact source commit or composition,
the SHA-256 of the npm archive actually used for the offline install, and the
runtime/toolchain versions in the accompanying evidence. Do not substitute a
matching package version, an archive from another checkout, or the help
digest for that evidence.

The harness then measures fresh
processes, seeded interleaving, temporary HOME/CWD, five warm-up runs per
case and 60 timed runs per case. Debian 13 x86_64, Node 24.22.3, Bun 1.3.5,
Rust 1.85.1, warm filesystem/runtime caches:

| Entry | p50 ms | p95 ms |
| --- | ---: | ---: |
| Existing npm wrapper | 86.59 | 112.21 |
| Full TypeScript, direct Bun | 56.19 | 68.22 |
| Lightweight Bun control, same static help | 18.06 | 21.15 |
| Rust native help | 1.10 | 1.38 |

Stripped release binary: 362,976 bytes on this host, dynamically linked as
built; this is not an installation-size or platform-portability result. The
lightweight Bun control isolates part of the eager import overhead; it is
not a prototype production TS parser. Do not extrapolate to network latency,
Queue time, memory usage, or other OS/architectures. Verify all parity and
record performance outside mandatory wall-clock CI thresholds.

## Linux follow-up: peak RSS and apparent install bytes

Scope: positional `help` only at native commit
`2d1180755861fbab450b7a61e3a8379d3ae2e4aa`. The existing TS baseline is
an offline npm install of main `6b528dd36fd08ee1f084156c9edd5824aa891e02`;
the real lightweight control is the **same main** plus Drafts
[#1](https://github.com/lqjack/neura-cli/pull/1) `4fed90902710f339a8fd791ac4fa2de5b3b0eb5d`,
[#5](https://github.com/lqjack/neura-cli/pull/5) `b3b008c8776170c12c5f4d17d0606a9b142304f0` and
[#6](https://github.com/lqjack/neura-cli/pull/6) `275737de47bc1ad680de2fbeeda6a27f0aa392d3`
with disjoint paths (composed tree `48452366d20a680a1640a63b3e58f3b2b1cd144a`).
Pack with `npm pack --offline --ignore-scripts` and install each archive
in an empty prefix with `npm --prefix PREFIX install --offline --ignore-scripts --no-audit --no-fund --no-package-lock ARCHIVE DOTENV_TGZ YAML_TGZ`,
using trusted local dotenv 16.6.1 and yaml 2.9.0 tarballs.

Archive SHA-256 (main, then lightweight):

- `30eeefb5cb54965cbaccdbef7b689e2c9defc578cfda31ed4ee8d6754df6d140`
- `51e9fcd36fa4d3b32ba721d33f6f8208fbe1ac18d2f09b49acdc652d90b2bb6b`

Linux x86_64, CPU 0, Node 24.22.3, Bun 1.3.5, Rust 1.85.1. Fifty fresh
processes per case after five warmup rounds, shuffled per round (seed 2230),
from isolated HOME and an unrelated CWD. All runs exited 0 with empty stderr
and 3,251 identical stdout bytes (SHA-256
`63ac9e24f850994f8a652353384aa147e6ea52b7dda455ffd741bff8e9fc29f0`).

| Entry | p50 RSS (KiB) | p95 RSS (KiB) |
| --- | ---: | ---: |
| Main installed Node → Bun | 55,932 | 56,572 |
| Main installed TS, direct Bun | 56,068 | 56,836 |
| Lightweight installed Node → Bun | 35,516 | 35,516 |
| Lightweight installed TS, direct Bun | 35,508 | 35,512 |
| Native Rust experiment | 944 | 972 |

This is Linux `wait4`/`ru_maxrss`: the largest individual resident peak
accounted for in the reaped process and descendants it waited for. In a wrapper
row it is **not** Node-only RSS, the sum of Node and Bun peaks, or the maximum
simultaneous process-tree memory. The direct-Bun rows measure Bun without the
Node launcher. Do not compare these figures with container memory totals.

| Local artifact | Main bytes | Lightweight bytes |
| --- | ---: | ---: |
| Compressed CLI npm tarball | 1,085,471 | 1,086,545 |
| Regular-file apparent bytes in clean npm prefix, incl. dependencies | 2,189,446 | 2,192,112 |

For prefix bytes, sum `stat().st_size` for regular files, excluding symlinks,
directory metadata and external caches. The opt-in Rust executable was 362,976
bytes (stripped, dynamically linked); the preinstalled Node and Bun executable
files were 126,951,512 and 104,272,464 bytes. These are separately reported
file lengths, not full runtime installs or additive system costs; they exclude
shared libraries, allocation overhead and caches.

### Replay the RSS sample (Linux)

Compile the following helper with `cc -O2 -Wall -Wextra peak-rss.c -o peak-rss`.
Call it as `./peak-rss OUT ERR /absolute/path/to/command [args...]`, with a
clean environment that sets HOME and PATH and the same process affinity for
all arms. Use the installed `PREFIX/node_modules/.bin/neura help` in wrapper
arms and `/absolute/bun PREFIX/node_modules/@neuradesk/cli/src/cli.ts help`
in direct arms. Rust uses `neura-native-experiment help`. Validate each
reported exit and captured OUT/ERR before accepting its KiB sample. Interleave
the commands with a seeded shuffle per round, keep rounds 6–55, then calculate
the median and nearest-rank 95th percentile per entry. The Python benchmark
also emits `paired_against_rust_native`: baseline minus Rust elapsed time
for the same measured round, summarized as median, nearest-rank p95 and
positive/tied/negative round counts (positive means Rust was faster). This
is not the difference of two overall medians; warmups never enter the pairs.
The lightweight Bun arm is a runtime control, not a production speed claim.

```c
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <spawn.h>
#include <stdio.h>
#include <string.h>
#include <sys/resource.h>
#include <sys/wait.h>
#include <unistd.h>
extern char **environ;
int main(int argc, char **argv) {
    if (argc < 4) return 125;
    posix_spawn_file_actions_t files;
    if (posix_spawn_file_actions_init(&files)) return 125;
    if (posix_spawn_file_actions_addopen(&files, STDOUT_FILENO, argv[1], O_TRUNC|O_CREAT|O_WRONLY, 0600) ||
        posix_spawn_file_actions_addopen(&files, STDERR_FILENO, argv[2], O_TRUNC|O_CREAT|O_WRONLY, 0600)) return 125;
    pid_t pid;
    int e = posix_spawn(&pid, argv[3], &files, NULL, argv+3, environ);
    posix_spawn_file_actions_destroy(&files);
    if (e) { fprintf(stderr, "posix_spawn: %s\n", strerror(e)); return 125; }
    struct rusage usage;
    int status;
    while (wait4(pid, &status, 0, &usage) < 0) {
        if (errno != EINTR) { perror("wait4"); return 125; }
    }
    if (!WIFEXITED(status)) return 126;
    if (printf("%d %ld\n", WEXITSTATUS(status), usage.ru_maxrss) < 0) return 125;
    return 0;
}
```

The Linux help-only resource measurements favor the native probe, but do not
justify replacing the default runtime. Keep the lightweight TS change separate
and require macOS/Windows checks plus equivalent non-help command contracts
before broadening native distribution.

## Linux follow-up: runtime packaging constraints

Tested the exact x86-64 Linux release artifact from runtime commit
`2d1180755861fbab450b7a61e3a8379d3ae2e4aa` (source carried unchanged by
docs head `9f500a872e5d8a138f533e7d16517e2101a37f0e`). SHA-256:
`6c8e52d9f8ef885cb826f67c3ed9af30710f075b0dbb7155f8fb8c39ecc79fda`.

| Property | Observed |
| --- | --- |
| Object | ELF64 LE PIE, x86-64-baseline ISA note |
| Program interpreter | `/lib64/ld-linux-x86-64.so.2` |
| Direct `DT_NEEDED` | `libgcc_s.so.1`, `libc.so.6` |
| `RPATH` / `RUNPATH` | Neither |
| Highest versioned glibc requirement | `GLIBC_2.34` (including the undefined `__libc_start_main` reference) |

To inspect an exact Linux artifact offline:

```sh
sha256sum "$artifact"
LC_ALL=C readelf -hW "$artifact"
LC_ALL=C readelf -nW "$artifact"
LC_ALL=C readelf -lW "$artifact" | grep 'Requesting program interpreter'
LC_ALL=C readelf -dW "$artifact" | grep -E 'NEEDED|RPATH|RUNPATH'
LC_ALL=C readelf -VW "$artifact" | sed -n '/Version needs section/,$p'
LC_ALL=C objdump -T "$artifact" | grep -F '(GLIBC_2.34)'
```

The static readback establishes a glibc symbol requirement, not support for
every environment that reports glibc 2.34. A minimal read-only mount namespace
on the same host contained just the binary, the same host's glibc 2.41 loader
and libc, and its libgcc, with empty working directory/HOME and no runtime in
PATH. Direct launch (not via an explicitly selected dynamic loader) returned
0, empty stderr and the exact 3,251 help bytes from above. Removing
`libgcc_s.so.1` made the same launch exit 127 with zero stdout and a missing
library diagnostic. No new runtime was installed.

### Paired older-userspace replay

Reused the exact native binary above, without rebuilding. On the same x86-64
Linux 6.18.57 kernel we ran two minimal, separately extracted distro userspaces.
APT validated the signed vendor indexes and package hashes before extraction.
At execution the distro root and fixture stage were mounted read-only inside
Bubblewrap, with private temporary storage, a synthetic working directory and
HOME, a cleared environment, and socket creation/connect denied. There were no
host-library mounts or service calls. These are userspace tests, not guest-OS
boots, ISA compatibility tests, or certifications for a target distro.

| Extracted amd64 userspace | Native positional `help` | Installed Node/Bun CLI |
| --- | --- | --- |
| Debian Bullseye, `libc6 2.31-13+deb11u11`, `libgcc-s1 10.2.1-6` | Exit 1, zero stdout; loader reports missing `GLIBC_2.32`, `GLIBC_2.33` and `GLIBC_2.34` | `help`, `--help`, `-h` and synthetic local catalog all pass |
| Ubuntu Impish archive, `libc6 2.34-0ubuntu3.2`, `libgcc-s1 11.2.0-7ubuntu2` | Exit 0, exact 3,251 stdout bytes, empty stderr | Same four cases pass |

The control is the offline npm-installed composition of #1/#5/#6, using the
actual `node_modules/.bin/neura` entry (Node 24.22.3 and Bun 1.3.5), not an
unpacked bundle or a replacement launcher. The measured composition used
main `6b528dd36fd08ee1f084156c9edd5824aa891e02`, #1 `4fed909`,
#5 `b3b008c`, and #6 `275737d` (tree
`48452366d20a680a1640a63b3e58f3b2b1cd144a`). The npm pack SHA-256 is
`51e9fcd36fa4d3b32ba721d33f6f8208fbe1ac18d2f09b49acdc652d90b2bb6b`.
Each passing help variant had the same stdout hash
`63ac9e24f850994f8a652353384aa147e6ea52b7dda455ffd741bff8e9fc29f0`.
The installed `connector list --plugin local-probe --json` opened a synthetic
bundled YAML catalog and returned the expected 254-byte JSON (SHA-256
`d2e18ed604342e28d719164bb911b11af625ee924df7442b2766c387ecc0f298`);
the native binary on 2.34 correctly rejected that unsupported command with
exit 2. Check the actual launch rather than only `ld.so --list`: the Bullseye
loader listed dependencies and returned 0 despite emitting version errors.

For an offline recheck, pin the package sources and hashes, extract each
set into its own directory without installing it, and expose only that
userspace and an isolated stage containing the exact artifacts and fixture
above. Inspect the distro libc and dependency paths inside the sandbox, then
run both commands directly via their actual entry points and capture exit,
stdout bytes and stderr. The libc package hashes were
`05f7264da867b37f4c5ce49266b558ea1e81e05a9464f623152fca70f3550282`
(Bullseye) and `2d0509f10c42ad55da3e4ec721288ca6afa7e2db13eaf7a4b7f819e4d4ef3e47`
(Impish). The applicable signed archive indexes came from
[Debian Bullseye](https://deb.debian.org/debian/dists/bullseye/InRelease)
and [Ubuntu Impish updates](https://old-releases.ubuntu.com/ubuntu/dists/impish-updates/InRelease).
Impish is an archived fixture, not a suggested deployment target.

**Decision:** this binary would fail on a tested glibc 2.31 userspace where
the installed CLI works. Keep Rust opt-in. If 2.31 is part of the supported
floor, build a compatible native artifact and repeat the packaged install/run
check before considering a default switch. Other glibc builds, musl, CPU
generations, macOS, Windows, and real installed-host distribution remain
unverified. No published package or default entry changed.

## Next decision

Optimize a lazy TS entry as a credible cheaper option. If short-command
latency remains material, pilot a native read-only command with an explicit
compatibility contract and shared acceptance fixtures. Next gates: Linux x64,
macOS arm64 and Windows x64 execution/distribution, p95, RSS, install size,
diagnostic output and UX. Any real network command must preserve established
URL/credential precedence, exact scope, timeout/retry/error and approval
semantics. Do not move actions or submissions until a durable request identity
and compatibility tests exist; do not use this experiment to change
lqjack/neura-os#1220 publication or #1217 production routing.

Rust optimization reference:
[The rustc book — Codegen Options](https://doc.rust-lang.org/rustc/codegen-options/index.html).

## Linux output-sink parity

On the pinned Linux builds above (one native executable and the main and
lightweight archives, each via the installed wrapper and direct Bun), one normal
`help` per entry returned 0, no stderr and the same 3,251 stdout bytes. Five
fresh attempts per entry per failure mode produced:

| Stdout sink | Native Rust | Main and lightweight, both entry points |
| --- | --- | --- |
| Pipe with its read end already closed | Exit 0, no stderr | Exit 0, no stderr |
| Linux `/dev/full` | Exit 1; reports `No space left on device (os error 28)` to stderr | Exit 0, no stderr |

No disk was filled. To replay offline, for each **absolute** command prefix use
a fresh empty current directory and clean HOME, with the matching Node/Bun on
PATH. In Python, use either `read_fd, fd = os.pipe(); os.close(read_fd)` or
`fd = os.open('/dev/full', os.O_WRONLY)`, then run
`subprocess.run([*cmd, 'help'], stdout=fd, stderr=subprocess.PIPE, env=env, cwd=cwd, timeout=5)`
and close `fd` in a `finally` block. Compare both return code and stderr;
use `stdout=subprocess.PIPE` for the normal byte control.

A deliberate pipe close is quiet in both builds. A hard output failure is not
exit-status compatible; the native experiment surfaces it. Keep the experiment
optional. Before replacing the default, explicitly decide and test which
output-error contract to support rather than silently changing it. This only
covers the Linux `help` path; no packaging, runtime default, or release change.

## Linux startup vs. the current fast help entry

This is the positional `help` comparison for #2 against the actual installed
fast path, not the older eager TypeScript baseline. Native source
`2d1180755861fbab450b7a61e3a8379d3ae2e4aa` is byte-identical in runtime files
to Draft #3 at `48f4821673999937faa9248bbbf8600474c786b7`. The native binary
SHA-256 was `6c8e52d9f8ef885cb826f67c3ed9af30710f075b0dbb7155f8fb8c39ecc79fda`.
The exact #6 checkout was `33f45a554070cb00ab3a7001ad645517fb10a0af`, tree
`90151986214133156eabd660aa4730581ad5ef96`, and its freshly packed,
offline npm-installed archive SHA-256 was
`aa44debaa6d4dbf3c73a1a6a7c70bab79e992071a33c7ae8e53c02e58efa0ebb`.
A separate sensitivity used #1 + #5 + #6, archive SHA-256
`4ed8fa363055efc58423817b6adcfb9e50263c2960fca9979f099acab4ca6af8`.

| Exact Linux process entry | p50 ms | p95 ms |
| --- | ---: | ---: |
| Rust, opt-in | 2.02 | 2.56 |
| #6 installed npm launcher | 40.63 | 48.04 |
| #6 installed source via direct Bun | 10.62 | 12.29 |
| #1 + #5 + #6 installed npm launcher | 42.01 | 51.55 |
| #1 + #5 + #6 installed source via direct Bun | 10.78 | 12.61 |

To replay, pack and install offline as above in empty prefixes; verify the
installed files against archive members. Compare actual
`PREFIX/node_modules/.bin/neura help`, direct Bun with
`PREFIX/node_modules/@neuradesk/cli/src/cli.ts help`, and the exact Rust
binary. Use one Linux x86_64 host and CPU affinity, empty HOME/CWD, Node
24.22.3, Bun 1.3.5, warm caches, and 15 warmups then 100 fresh timed
processes per arm. Shuffle all arms in every round with seed 856; report
median and nearest-rank p95 from process launch to exit, including capture.
All 575 invocations (warmups included) exited 0 with empty stderr and exactly
3,251 stdout bytes, same digest as above. TS `--help` is a byte-parity smoke
only, not timed or supported by this Rust experiment.

Rust p95 is 79% lower than the direct fast Bun control on this measurement,
above #2's 30% threshold for this command only. Keep it opt-in: the tested
glibc 2.31 failure and output-error difference above still apply. No
migration, package publication, default switch, or cross-platform result.

## Paired Linux amd64 musl and GNU replay (2026-12-01)

The experiment source is pinned to `2a04497253771aa174fc5096647c667339184020`.
Verified the nine experiment blobs; used read-only, digest-verified Docker
Official Image layers in separate network-disabled Linux namespaces, on one
kernel (6.18.64). No host runtime libraries were mounted. This is a userspace
comparison, not a test of an old kernel or a release build for every Linux host.

| Input | Docker Official Image Linux amd64 manifest digest |
| --- | --- |
| Rust 1.85.1 Alpine, GCC 14.2 / musl | `sha256:813376c206852d4250641eb86720c04fd20fbc6547d1a030c93a45b22a1303a3` |
| Rust 1.85.1 slim Bookworm, GCC 12.2 / glibc 2.36 | `sha256:3490aa77d179a59d67e94239cca96dd84030b564470859200f535b942bdffedf` |
| Debian Bullseye slim / glibc 2.31 | `sha256:70509c95d1857a3704c0a5d92ee2e0adac95f612a9386889d70760bfd7c1ebba` |

In each matching Rust userspace run `cargo test --locked --offline --target TARGET`
and `cargo build --release --locked --offline --target TARGET`, with
`x86_64-unknown-linux-musl` or `x86_64-unknown-linux-gnu`. Both targets passed
the two integration tests. Two fresh musl builds matched byte-for-byte: 457,016
bytes, SHA-256 `96f1eddf3e3b95f10a5bc1ad57e4cabe68bbfacfe82765915d0c60eb30c8df90`;
`readelf -lW` and `-dW` show no program interpreter or shared dependency.
The fresh GNU control was 362,976 bytes, SHA-256
`fe9d14f39be8e89b54c16dc802565bcc72d0cdf14c0c62eb3ac2d6bf03ca7dc3`; it
requests the glibc loader and needs `libgcc_s.so.1` and `libc.so.6`. It is
not the previous GNU binary.

| Release artifact | Bullseye 2.31 | Bookworm 2.36 |
| --- | --- | --- |
| musl positional `help` | Pass | Pass |
| fresh GNU positional `help` | Exit 1: missing `GLIBC_2.32`, `2.33`, `2.34` | Pass |

Pass means exit 0, exactly 3,251 expected stdout bytes (SHA-256
`63ac9e24f850994f8a652353384aa147e6ea52b7dda455ffd741bff8e9fc29f0`)
and empty stderr. The musl artifact also passed on Alpine. There and on
Bullseye, unsupported aliases and connector commands still exit 2; an already
closed pipe was quiet (5/5), and `/dev/full` returned exit 1 (5/5).
The separately installed #8 npm-pack control
(`4e2dffc5b76d7dd6461cabed1c843f520b3ee935cfa4da24ff508138dbc67ae2`)
via Node 24.22.3 and Bun 1.3.5 passed `help`, `--help` and `-h` on Bullseye;
it is not the older #1/#5/#6 comparison archive and was not published.

**Decision:** musl fixes this tested GNU loader failure for the opt-in
help-only experiment, not full CLI parity. Keep the shipped npm entry and
default unchanged. Packaging and signing, platform and kernel coverage, and
alias, connector and output-error parity still need their own acceptance.

## Same-run Bookworm timing: portable help-only binary (2026-12-01)

Measured the **exact two new artifacts** from the preceding replay, not the
historical GNU executable. The two controls are the actual installed #8
npm entry and the **same** package's real fast TypeScript entry run directly
by Bun. The #8 lock/package build is from
`cc7f309d78371937857c9a7e626ae46c5e2233d3` and its recorded offline pack
digest is the one above; this is a Draft comparator, not a published product.
All 319 regular archive members across the CLI, dotenv and yaml matched the
cleanly installed bytes, and the npm entry symlink resolved to the packaged
launcher. No synthetic print-only TS comparator was used.

AMD EPYC 9V74, Linux amd64 kernel 6.18.64, digest-pinned Bookworm userspace
(glibc 2.36), Node 24.22.3 and Bun 1.3.5. Each run pinned one logical CPU, with
15 shuffled warmup rounds then 100 fresh processes per entry; windows include
launch, exit and stdout/stderr capture, but not namespace setup. All 1,380
invocations (warmups included) exited 0 with empty stderr and the pinned
3,251 bytes. Times are p50 / nearest-rank p95 in milliseconds.

| Seed / logical CPU | Static musl | Fresh GNU | Installed npm → Node → Bun | Direct Bun, real #8 | musl p95 reduction vs direct Bun |
| --- | ---: | ---: | ---: | ---: | ---: |
| 2253 / 0 | 0.670 / 0.996 | 1.150 / 1.718 | 34.248 / 38.605 | 9.412 / 11.264 | 91.16% |
| 2254 / 0 | 0.696 / 1.210 | 1.272 / 2.040 | 35.259 / 42.365 | 9.887 / 14.610 | 91.72% |
| 2255 / 1 | 0.696 / 1.382 | 1.210 / 1.839 | 35.243 / 45.458 | 9.780 / 12.915 | 89.30% |

The static artifact adds 94,040 bytes (+25.9%) over the fresh GNU executable.
It cleared #2's 30% p95 threshold in all three same-host runs for positional
`help`, including against the leaner direct-Bun control. These are warm-cache
process measurements on one host, not an inference about cold starts, memory,
full CLI behavior, other platforms, or remote work. Keep this opt-in: no
default, runtime release, npm package, or CI policy changed. Alias and
connector parity plus supported platforms and packaging still gate expansion.

### Replay the four-arm timing

Build the two pinned Rust artifacts described above. Install the recorded #8
tarball offline in an empty prefix with the reviewed dotenv and yaml tarballs.
Verify SHA-256 for each artifact, compare installed archive members, and check
the installed launcher resolves to `@neuradesk/cli/bin/neura.js`. Use the fresh
GNU Bookworm rootfs from the pinned manifest above. Mount the Node and Bun
executables at `/tmp/runtime`, the npm prefix's `node_modules` at
`/tmp/installed`, and a staging directory at `/tmp/bench` with the two binaries
named `musl` and `gnu`, the pinned `src/help.txt` copied as `help.txt`, and
[`benchmark-bookworm.cjs`](benchmark-bookworm.cjs). Mount these inputs read-only
inside a network-disabled namespace; use empty `/tmp/home` and `/tmp/work`.
Pin the runner and all descendants to CPU 0 or 1 (or adapt the CPU IDs if those
aren't available), then run `/tmp/runtime/node /tmp/bench/benchmark-bookworm.cjs
SEED CPU --include-input-receipt` once per row. Use a decimal seed between 0 and 4294967295 and a single logical CPU ID (not a range or list). Both report modes verify
the installed npm link, executable launcher, Node shebang and child PATH Node
before and after timing. Run in the pinned read-only stage; those observations
do not exclude a transient swap on writable inputs. With the receipt flag, the
harness checks the installed launcher and Node resolve to the intended files
and reports SHA-256 of the harness, runtimes, binaries, selected help-path
files, and reference bytes after verifying the same digests before and after
the sample. A mismatch suppresses the report. This does not hash the full rootfs or installed tree, and does not
detect a transient mutation restored before the reread; retain read-only mounts
and the independent archive, rootfs and runtime provenance checks. Without
the flag the historical report format is unchanged. JSON contains all elapsed
samples; recompute median and
nearest-rank p95 before comparing. Validate the receipt logic separately with
`node --test experiments/native-cli/test-benchmark-bookworm.cjs` (synthetic
process durations, not a performance run). Exact runtime SHA-256: Node
`acbe4b8d9153b841ed0697cbfc4f93e767386620edb745ab9358306c0a6f31aa`, Bun
`bbc0e1396336c4b6980bacc87747ea45dd733ce31321f3ba5c00a023aa035e69`.


For an auditable new run, add `--include-round-samples` to `benchmark.py`.
Its optional `round_samples` array contains only measured rounds, in chronological
order, with each arm and its unrounded elapsed milliseconds in actual execution
order. Subtract the corresponding Rust sample within each round to recompute the
paired summary. Default JSON is unchanged, warmups are not included, and any
failed parity or input fingerprint check still suppresses the entire receipt.
With or without the flag, the help digest describes the exact bytes used for
comparison. If the snapshot changes by the final readback, no report is emitted.

### Apply the 30% short-command p95 criterion (#2)

Use raw `round_samples` from a complete, equivalent run. For each arm
independently, sort its elapsed samples and use index `ceil(0.95*n)-1`.
Compare Rust with each actual CLI baseline separately:
`100 * (1 - rust_p95 / baseline_p95)`. Apply the 30% benchmark to unrounded
values, not the displayed two-decimal values. Missing raw samples or a
nonpositive baseline p95 make this comparison unavailable. The Python report
includes `single_run_short_command_p95_vs_rust` for `bun-direct` and
`npm-wrapper` using the measured unrounded marginal values. This is not a
CI threshold or an adoption decision, and it does not evaluate the lightweight
synthetic control. Use `--include-round-samples` for independent recomputation.

`paired_against_rust_native.p95_delta_ms` is instead the upper percentile of
per-round savings. It can be positive even when Rust's own p95 is worse.
Report the paired faster/tie/slower counts alongside the per-arm comparison;
neither one run nor the lightweight Bun control is sufficient to conclude
stable adoption. Keep the exact package/platform receipts and repeat against
the optimized TypeScript CLI on each supported platform before deciding.

## Historical Linux fast-path replay (Bun 1.4.5)

This used the **then-current main layout with the fast TypeScript help path**,
not the historical eager entry. Baseline main
`66b5c4ee6c52dc1cec153326e05de59acd56067a` (all 85 tracked blobs verified).
The offline npm archive actually installed for the run had SHA-256
`dc8004b7d6a81bab13dfbee31d64d228f87de6f3fea2666e8fb28d7f88510bf0`.
This was a local archive, not a public registry version.

The measurement harness and Rust source were pinned to
`caa7facfcd5684818dbfd342a2b2fbb31a99d1b8`. Debian 13 x86-64, CPU affinity 0,
warmed caches, Node 24.22.3, Bun 1.4.5, Rust/Cargo 1.85.1.
The GNU binary was 362,976 bytes and dynamically linked
(SHA-256 `6c8e52d9f8ef885cb826f67c3ed9af30710f075b0dbb7155f8fb8c39ecc79fda`).
The Bun archive passed npm integrity, and dotenv 16.6.1 and yaml 2.9.0
matched the lockfile; installation used local tarballs, offline with scripts
disabled. The harness fingerprints and checks each timed input before and
after measurement.

For historical replay, check out the pinned harness/Rust revision above, build
the native binary offline, and point it at the package directory from the
verified historical archive and its locked offline install. Do not use the
different baseline listed under **Reproduce**. Run this command three times on
the same pinned CPU:

```bash
python3 benchmark.py \
  --node /absolute/path/to/node --bun /absolute/path/to/bun \
  --native target/release/neura-native-experiment \
  --packaged "$PREFIX/node_modules/@neuradesk/cli" \
  --n 60 --include-round-samples
```

The historical harness launched `node bin/neura.js help` from the installed
package. It did not time the executable entry created by npm. For a **new**
POSIX measurement, use the current harness and matching newly pinned archive,
add `--installed-bin "$PREFIX/node_modules/.bin/neura"`, and require the
receipt to report `npm_wrapper_launch=installed_npm_bin`. Treat that as a
different launch mode; do not combine it with the historical samples.

The historical harness interleaved four arms once per round and checked the
expected 3,251 stdout bytes, empty stderr and successful exit on every
invocation. **720 timed invocations** matched (plus 60 warmups). Two Rust
integration tests and 18 benchmark acceptance tests passed.

| Marginal p95 (ms) | Run 1 | Run 2 | Run 3 |
| --- | ---: | ---: | ---: |
| Explicit Node launcher → Bun (from offline-installed package) | 36.91 | 39.12 | 38.65 |
| Then-current TypeScript help, direct Bun | 5.49 | 5.84 | 5.96 |
| Synthetic static-print Bun control | 13.22 | 14.59 | 14.26 |
| Rust GNU positional help | 2.21 | 2.17 | 2.20 |
| Rust p95 reduction vs direct Bun | 59.76% | 62.88% | 63.12% |

The last row uses unrounded within-run marginal p95s:
`100 × (1 − Rust p95 / direct Bun p95)`. Rust was faster in 180/180
matching rounds versus the direct Bun baseline; these rounds are not
independent hosts. Direct Bun now beats the old synthetic static-print arm,
so the synthetic arm is not a proposed replacement or the adoption baseline.
The paired results do not isolate why Bun is faster than in the old
experiment: CLI entry code and toolchain differ.

Report SHA-256s:
- `bf363a791908753f834c4143962ded9e4235471206a5f7ab7e8c8e75a607395e`
- `bc93abacbc22385fd66f2c6f404e06993df9902a6e495257b3ffac981cbe291f`
- `f69923efbc150235a5568d0f89c895889638fcb46e201080f4ea56b2d17673f2`

This passes the 30% local comparison for positional help only. It does not
measure `--version`, other commands, network/queue latency, memory, binary
portability, or public package acceptance. The current TypeScript entry
remains the default; compare macOS and Windows artifacts before adopting
any new default or release path.

## Static musl versus GNU on current Linux main

The current Draft's five Cargo inputs (`Cargo.toml`, `Cargo.lock`, source,
help snapshot and integration test) were verified by Git blob before the
build. On Debian 13 x86-64, Cargo/rustc 1.85.1 built the musl target offline
using the [official 1.85.1 component manifest](https://static.rust-lang.org/dist/channel-rust-1.85.1.toml);
the target std archive SHA-256 was
`a2a99b60e86214a836e53396f3a0716a48724902b9dd8c69f146897efc76691e`.
Both Rust tests passed. The 457,016-byte binary has no ELF interpreter or
shared dependency and is byte-identical (SHA-256
`96f1eddf3e3b95f10a5bc1ad57e4cabe68bbfacfe82765915d0c60eb30c8df90`)
to the musl artifact in the earlier Bullseye/Bookworm/Alpine witness.
Those are historical userspace runs of the same bytes, not new cross-host
runs. The modern GNU control is 362,976 bytes.

We compared both Rust artifacts with the current fast TypeScript path on the
same host: CPU 0, Node 24.22.3, Bun 1.4.5, and the current-main local npm
archive above. The installed package file set and bytes matched that archive
before and after, and socket creation was blocked in the benchmark process
and its children. Three runs interleaved four commands in balanced blocks
(seeds 845, 1119 and 2237; 60 measured rounds and 5 warm-up rounds each).
All 720 measured and 60 warm-up invocations matched the exact 3,251 bytes,
empty stderr and exit 0.

| Warm positional help, marginal p95 (ms) | 845 | 1119 | 2237 |
| --- | ---: | ---: | ---: |
| Installed Node launcher → Bun | 41.75 | 38.88 | 40.47 |
| Direct Bun, current TypeScript | 5.82 | 5.56 | 5.85 |
| Rust GNU | 2.13 | 2.29 | 2.30 |
| Rust static musl | 1.53 | 1.49 | 1.57 |
| Musl reduction versus direct Bun, unrounded calculation | 73.65% | 73.27% | 73.14% |

Musl was faster than direct Bun in 180/180 matched rounds and faster than
GNU in 130/180. This is one Linux host, not an independent-platform count.
The extra 94,040 bytes buy a static Linux artifact rather than a new feature.

A separate 30-round-per-arm Linux `wait4` sample (not part of the timings)
reported invocation peak RSS median/p95 KiB of 29,808/30,108 (Node→Bun),
29,712/30,108 (direct Bun), 962/976 (GNU), and 290/328 (musl). These are
kernel-reported maxima, not sums across a process tree; use sub-MiB values
only as approximate observations (the `/usr/bin/true` calibration was
384 KiB). The raw timing and RSS receipt SHA-256 is
`948fd3f564936f63ac51da0f6e8b4be495a089300103b78e234e98450a5eaf4d`.

For Linux opt-in help, prefer the static musl candidate if those userspace
floors matter. It remains help-only and does not replace the npm entry.
The uncompressed binary is not a measured install footprint. macOS/Windows,
release packaging, commands beyond positional help and real workflow yield
remain open.

## Linux exact `--version` follow-up

This is a comparison of two fresh-process paths for **exactly** `--version`:
the real offline-installed npm launcher and the opt-in Rust experiment. It is
not a comparison of full CLI behavior or proof of the 100× target.

Recorded inputs: Draft `507d02363fc67a4f4b872abd93045580e99d3cce`;
GitHub test merge `3583ce17bc0b02f4f588ab166ab30146154e39d8` over main
`7618258e760d37744e1a388d14144045aa4a3aee`. The matching locally packed
`@neuradesk/cli@0.1.2` archive contained 78 files and had SHA-256
`cafcc3de52e6b4733642c3f265063a03e3121ea5af1323c9388e2a54c741ef55`.
Scoped to Linux x86_64, Node 24.24.0, Bun 1.3.5, Rust 1.85.1, warm caches.

To reproduce, work from the exact test-merge tree (or record a new tree
separately). Use the repository packaging verifier and lock-verified local
dependency archives; offline-install into a disposable prefix with scripts
disabled and verify the installed identity. Run the parity wrapper described
above before collecting timings. For a separately retained opt-in binary,
build from the same source with Cargo `--offline --locked --release`, taking
`NEURA_NATIVE_PACKAGE_VERSION_LINE` from the root manifest version plus one LF
as the wrapper does. Point the comparison at the actual npm-installed bin
and that rebuilt binary; do not time Cargo builds or positional help.

The predeclared sampling plan ran three 60-pair blocks, four excluded warmups
per arm per block, and shuffled 30 of each within-pair order with seeds 622,
623 and 624. Each timed sample ran a fresh process from the same disposable
HOME/CWD, required stdout to equal the exact package version plus LF, stderr
to be empty and exit code to be zero. Wall-clock timing included subprocess
launch, exit and output collection. Verify the executable, package manifest,
archive and measurement inputs before and after sampling; reject the result
on parity failure or input drift. Report median and nearest-rank P95, with no
outlier deletion.

| Sample | Installed median / P95 (ms) | Rust median / P95 (ms) |
| --- | ---: | ---: |
| Block 622 | 86.514 / 161.649 | 1.749 / 5.852 |
| Block 623 | 126.171 / 220.897 | 2.226 / 7.013 |
| Block 624 | 95.436 / 142.349 | 1.716 / 4.119 |
| Pooled, 180 samples per arm | 101.035 / 199.840 | 1.857 / 5.899 |

The pooled ratios were about 54× at the median and 34× at P95, below 100×.
Block variability is visible above. These results do not estimate end-to-end
CLI performance, resource savings, macOS or Windows behavior, or production
behavior. No package was published.

### Linux stdout consumers: early close versus failed write

On one isolated Linux x86_64 host (Node 24.24.0, Bun 1.3.5, rustc 1.85.1),
compare the npm-installed bin from the **local** package archive at
`7618258e760d37744e1a388d14144045aa4a3aee` (SHA-256
`cafcc3de52e6b4733642c3f265063a03e3121ea5af1323c9388e2a54c741ef55`)
with the opt-in Rust binary from composition `3583ce17bc0b02f4f588ab166ab30146154e39d8`
(SHA-256 `2c33233a07af5f0dadc3c0fc18c9adef0931d3fa3fb6ae50843fb10ee577fb7e`).
This is a historical behavior check for Rust entry blob
`bb5766109156ec9119206dc705c089d790d87bb6`, not another benchmark. The latest
entry changes the unsupported-argument hint for version-enabled builds. Treat
the table below as evidence for the pinned historical binary, not a current
output-device result.

Run `help` and `--version` with each binary from an empty temporary HOME
and working directory, with networking blocked. Capture normal output;
then run with stdout connected to a pipe whose read end was closed **before**
launch; finally direct stdout to Linux `/dev/full` and capture stderr:

| Stdout sink | Installed CLI | Opt-in Rust |
| --- | --- | --- |
| Normal collector | Exit 0, empty stderr; 3,251 help bytes or 6 version bytes | Identical bytes and status |
| Pipe with no reader | Exit 0, empty stderr | Exit 0, empty stderr |
| `/dev/full` | Exit 0, empty stderr | Exit 1, diagnostic for a failed write (`ENOSPC`) |

Rust treats a closed reader as normal, but reports other output errors.
That is an intentional exception in the experiment, not full parity or
approval to replace the default launcher. Review the exception before
broadening adoption. This did not test macOS, Windows, publishing, or
other commands.

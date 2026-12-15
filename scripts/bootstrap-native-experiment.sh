#!/usr/bin/env bash
set -euo pipefail
umask 077
# Opt-in companion for the Rust experiment in neura-cli #3.
# Run from any shell via bash; no global PATH, sudo, release, or publish.
# With a verified checkout and SHA this bootstraps and runs Rust-only checks.
rust_version=1.85.1
rustup_version=1.29.3
state=""
checkout=""
expected_head=""
offline=0
die() { printf 'error: %s\n' "$*" >&2; exit 1; }
while [ "$#" -gt 0 ]; do
  case "$1" in
    --state|--checkout|--expected-head)
      [ "$#" -ge 2 ] || die "missing value for $1"
      case "$1" in
        --state) state=$2 ;;
        --checkout) checkout=$2 ;;
        --expected-head) expected_head=$2 ;;
      esac
      shift 2 ;;
    --offline) offline=1; shift ;;
    --) shift; [ "$#" -gt 0 ] || die 'provide a command after --'; break ;;
    --help) printf '%s\n' "Usage: bash scripts/bootstrap-native-experiment.sh [--state ABS_PATH] [--offline] [--checkout ABS_PATH --expected-head FULL_SHA] [-- COMMAND [ARG...]]"; exit 0 ;;
    *) die "unknown argument: $1" ;;
  esac
done
[ -n "$state" ] || state="$HOME/.local/share/neura-rust-$rust_version"
case "$state" in /*) ;; *) die '--state must be absolute' ;; esac
case "$(uname -s):$(uname -m)" in
  Linux:x86_64) host=x86_64-unknown-linux-gnu ;;
  Linux:aarch64|Linux:arm64) host=aarch64-unknown-linux-gnu ;;
  Darwin:arm64) host=aarch64-apple-darwin ;;
  Darwin:x86_64)
    [ "$(sysctl -in sysctl.proc_translated 2>/dev/null || printf '0')" != 1 ] ||
      die 'Rosetta is not native; rerun from an arm64 terminal'
    host=x86_64-apple-darwin ;;
  *) die 'unsupported host: use an approved native glibc Linux or macOS environment' ;;
esac
if [ "$(uname -s)" = Linux ]; then
  getconf GNU_LIBC_VERSION >/dev/null 2>&1 || die 'this build requires glibc Linux, not musl'
fi
if [ -n "$checkout" ] || [ -n "$expected_head" ]; then
  [ -n "$checkout" ] && [[ "$expected_head" =~ ^[0-9a-f]{40}$ ]] || die 'checkout requires --expected-head FULL_SHA'
  case "$checkout" in /*) ;; *) die '--checkout must be absolute' ;; esac
  command -v git >/dev/null || die 'git not found'
  command -v cc >/dev/null || die 'linker unavailable; install the approved host C tools first'
  actual_head="$(git -C "$checkout" rev-parse HEAD)"
  [ "$actual_head" = "$expected_head" ] || die "checkout HEAD mismatch: $actual_head"
  [ -z "$(git -C "$checkout" status --porcelain --untracked-files=all)" ] || die 'use a clean, separate checkout'
  [ -f "$checkout/experiments/native-cli/Cargo.toml" ] || die 'native experiment manifest is missing'
fi
mkdir -p "$state/home" "$state/cargo" "$state/rustup"
state="$(cd "$state" && pwd -P)"
export HOME="$state/home" CARGO_HOME="$state/cargo" RUSTUP_HOME="$state/rustup"
unset RUSTUP_DIST_SERVER RUSTUP_UPDATE_ROOT RUSTUP_TOOLCHAIN RUSTFLAGS CARGO_ENCODED_RUSTFLAGS \
  RUSTC RUSTC_WRAPPER RUSTC_WORKSPACE_WRAPPER CARGO_BUILD_TARGET NEURA_NATIVE_PACKAGE_VERSION_LINE
export RUSTUP_INIT_SKIP_PATH_CHECK=yes
rustup="$CARGO_HOME/bin/rustup"
tc="$rust_version-$host"
lock="$state/.setup-lock"
d=""
work=""
mkdir "$lock" 2>/dev/null || die 'setup state is locked by another run; check it before retrying'
cleanup() {
  if [ -n "$d" ]; then rm -rf -- "$d"; fi
  if [ -n "$work" ]; then rm -rf -- "$work"; fi
  rmdir "$lock"
}
trap cleanup EXIT
if [ ! -x "$rustup" ]; then
  [ "$offline" = 0 ] || die "offline mode: rustup is not cached"
  command -v curl >/dev/null || die 'curl not found'
  command -v shasum >/dev/null || die 'shasum not found'
  d="$(mktemp -d "$state/download.XXXXXXXX")"
  url="https://static.rust-lang.org/rustup/archive/$rustup_version/$host/rustup-init"
  fetch() { curl -q --proto '=https' --proto-redir '=https' --tlsv1.2 -fsSL --connect-timeout 10 --max-time 90 -o "$2" "$1"; }
  fetch "$url.sha256" "$d/init.sha256" || die 'unable to download the official rustup checksum from static.rust-lang.org'
  fetch "$url" "$d/rustup-init" || die 'unable to download the official rustup installer from static.rust-lang.org'
  read -r want _ < "$d/init.sha256"
  got="$(shasum -a 256 "$d/rustup-init" | awk '{print $1}')"
  [[ "$want" =~ ^[a-fA-F0-9]{64}$ ]] && [ "$got" = "$want" ] || die 'official rustup checksum mismatch'
  chmod 700 "$d/rustup-init"
  "$d/rustup-init" -y --no-modify-path --profile minimal --default-host "$host" --default-toolchain none
fi
if ! RUSTUP_AUTO_INSTALL=0 "$rustup" run "$tc" rustc -V >/dev/null 2>&1; then
  [ "$offline" = 0 ] || die "offline mode: pinned toolchain $tc is not cached"
  "$rustup" toolchain install "$tc" --profile minimal --no-self-update
fi
export RUSTUP_AUTO_INSTALL=0
# Local proof never takes compiler options, aliases or tool paths from the caller.
rust_run() {
  env -i HOME="$HOME" PATH=/usr/bin:/bin:/usr/sbin:/sbin LC_ALL=C \
    CARGO_HOME="$CARGO_HOME" RUSTUP_HOME="$RUSTUP_HOME" RUSTUP_AUTO_INSTALL=0 \
    CARGO_NET_OFFLINE=true CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$state/target}" \
    "$rustup" run "$tc" "$@"
}
for f in "$CARGO_HOME/config" "$CARGO_HOME/config.toml"; do
  [ ! -e "$f" ] || die 'isolated Cargo home contains additional configuration'
done
rustv="$(rust_run rustc -vV)"
cargov="$(rust_run cargo -V)"
printf '%s\n' "$rustv" "$cargov"
grep -Fx "release: $rust_version" <<<"$rustv" >/dev/null || die 'rustc version mismatch'
grep -Fx "host: $host" <<<"$rustv" >/dev/null || die 'rustc host mismatch'
[[ "$cargov" == "cargo $rust_version "* ]] || die 'Cargo version mismatch'
printf 'Rust and Cargo verified in %s\n' "$state"
if [ -n "$checkout" ]; then
  # Disposable clean cwd and isolated CARGO_HOME/RUSTUP_HOME, never use root or profile files.
  work="$(mktemp -d /tmp/neura-cargo-proof.XXXXXXXX)"
  cd "$work"
  parent="$(pwd -P)"
  while :; do
    for f in "${parent%/}/.cargo/config" "${parent%/}/.cargo/config.toml"; do
      [ ! -e "$f" ] && [ ! -L "$f" ] || die 'offline proof parent contains additional Cargo configuration'
    done
    [ "$parent" != / ] || break
    parent="${parent%/*}"
    [ -n "$parent" ] || parent=/
  done
  export CARGO_NET_OFFLINE=true CARGO_TARGET_DIR="$state/target-$expected_head"
  manifest="$checkout/experiments/native-cli/Cargo.toml"
  rust_run cargo test --manifest-path "$manifest" --locked --offline
  rust_run cargo build --manifest-path "$manifest" --release --locked --offline
  [ "$(git -C "$checkout" rev-parse HEAD)" = "$expected_head" ] || die 'checkout moved while testing'
  [ -z "$(git -C "$checkout" status --porcelain --untracked-files=all)" ] || die 'checkout changed while testing'
  printf 'Check complete for %s (Rust-only; installed Bun parity and performance not measured).\n' "$expected_head"
fi

if [ "$#" -gt 0 ]; then
  pinned="$(env -i HOME="$HOME" PATH=/usr/bin:/bin:/usr/sbin:/sbin \
    CARGO_HOME="$CARGO_HOME" RUSTUP_HOME="$RUSTUP_HOME" RUSTUP_AUTO_INSTALL=0 \
    "$rustup" which --toolchain "$tc" cargo)"
  case "$pinned" in "$RUSTUP_HOME"/toolchains/"$tc"/bin/cargo) ;; *) die 'Cargo resolved outside the exact pinned toolchain' ;; esac
  if [ -n "$checkout" ]; then cd "$checkout"; fi
  cleanup
  trap - EXIT
  exec env -i HOME="$HOME" PATH="${pinned%/*}:$PATH" LC_ALL=C \
    CARGO_HOME="$CARGO_HOME" RUSTUP_HOME="$RUSTUP_HOME" RUSTUP_AUTO_INSTALL=0 \
    CARGO_NET_OFFLINE=true "$@"
fi

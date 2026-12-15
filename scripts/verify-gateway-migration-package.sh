#!/usr/bin/env bash
# Offline package verification; optional install stays inside the temporary directory.
set -eu
smoke=false
dependency_archives=()
if [ "${1:-}" = "--smoke" ]; then
  smoke=true
  shift
  [ "$#" -gt 0 ] || { echo 'Smoke test requires local dependency tarballs' >&2; exit 2; }
  command -v bun >/dev/null || { echo 'Smoke test requires Bun on PATH' >&2; exit 2; }
  for archive in "$@"; do
    case "$archive" in *.tgz) ;; *) echo 'Expected a local .tgz dependency archive' >&2; exit 2;; esac
    [ -f "$archive" ] || { printf 'Missing dependency archive: %s\n' "$archive" >&2; exit 2; }
    dependency_archives+=("$(node -p 'require("node:path").resolve(process.argv[1])' -- "$archive")")
  done
elif [ "$#" -ne 0 ]; then
  echo 'Usage: verify-gateway-migration-package.sh [--smoke <local-dependency.tgz> ...]' >&2
  exit 2
fi
repo="$(cd -- "$(dirname -- "$0")/.." && pwd)"
# Check the release identity even in pack-only mode, before any packaging.
node - "$repo" <<'JS'
const { join } = require('node:path');
const root = process.argv[2];
const source = require(join(root, 'package.json'));
const lock = require(join(root, 'package-lock.json'));
const rootLock = lock.packages?.[''];
if (!rootLock || !['name', 'version'].every(key =>
  typeof source[key] === 'string' && source[key] &&
  source[key] === lock[key] && source[key] === rootLock[key])) {
  console.error('npm lock root identity does not match package.json');
  process.exitCode = 2;
} else if (!['bin/neura.js', './bin/neura.js'].includes(source.bin?.neura)) {
  console.error('package.json must expose the neura launcher at bin/neura.js');
  process.exitCode = 2;
}
JS
scratch="$(mktemp -d)"
trap 'rm -rf -- "$scratch"' EXIT
mkdir "$scratch/one" "$scratch/two" "$scratch/cache"
if [ "$smoke" = true ]; then
  bun "$repo/scripts/stage-locked-cli-deps.mjs" "$repo" "$scratch/dependencies" "${dependency_archives[@]}"
  dependency_archives=("$scratch/dependencies/"*.tgz)
fi
cd "$repo"
name="$(node -p 'require("./package.json").name')"
test "$name" = '@neuradesk/cli'
for dir in one two; do
  npm_config_cache="$scratch/cache" npm pack --offline --ignore-scripts --json --pack-destination "$scratch/$dir" >"$scratch/$dir/result.json"
done
filename="$(node -p 'require(process.argv[1])[0].filename' "$scratch/one/result.json")"
case "$filename" in neuradesk-cli-*.tgz) ;; *) echo 'Unexpected npm archive name' >&2; exit 1;; esac
cmp -- "$scratch/one/$filename" "$scratch/two/$filename"
pack_receipt="$(node - "$scratch/one/result.json" "$scratch/one/$filename" <<'JS'
const [manifest, archive] = process.argv.slice(2);
const fs = require('node:fs'), crypto = require('node:crypto');
const [p] = JSON.parse(fs.readFileSync(manifest, 'utf8'));
const source = require('./package.json');
if (p.name !== source.name || p.version !== source.version) {
  throw Error('npm pack identity does not match package.json');
}
for (const path of ['package.json','.env.example','CONTRIBUTING.md','bin/neura.js','tsconfig.json','src/cli.ts','src/lib/neura-cli/send-client.ts']) {
  if (!p.files.some(file => file.path === path)) throw Error('missing package entry: ' + path);
}
const digest = crypto.createHash('sha256').update(fs.readFileSync(archive)).digest('hex');
console.log(JSON.stringify({ name: p.name, version: p.version, digest, files: p.files.length }));
JS
)"
printf '%s\n' "$pack_receipt"

if [ "$smoke" = true ]; then
  mkdir "$scratch/home" "$scratch/install"
  catalog="$scratch/plugin bundles/package-smoke/assets/connectors"
  mkdir -p "$catalog"
  cat >"$catalog/connectors.yaml" <<'YAML'
version: 7
reference: offline-fixture
connectors:
  - id: packaged-dispatch
    label: Packaged dispatch fixture
    required: true
YAML
  # Clear credentials, project/user config and runtime overrides. Install only
  # local tarballs, then exercise npm's installed bin from an unrelated cwd.
  (
    cd "$scratch/home"
    env -i PATH="$PATH" HOME="$scratch/home" npm_config_cache="$scratch/cache" \
      npm --prefix "$scratch/install" install --offline --ignore-scripts --no-audit --no-fund \
      --no-package-lock "$scratch/one/$filename" "${dependency_archives[@]}" >&2
    node "$repo/scripts/verify-installed-cli-identity.mjs" "$scratch/install" \
      "$scratch/one/$filename" "$pack_receipt" "$scratch/one/result.json" >"$scratch/install-identity.json"
    env -i PATH="$PATH" HOME="$scratch/home" "$scratch/install/node_modules/.bin/neura" help >"$scratch/help.txt"
    # Help may bypass the full dispatcher. Exercise a real local YAML catalog.
    env -i PATH="$PATH" HOME="$scratch/home" NEURA_PLUGIN_BUNDLE_ROOT="$scratch/plugin bundles" \
      "$scratch/install/node_modules/.bin/neura" connector list --plugin package-smoke --json >"$scratch/catalog.json"
  )
  grep -Fx 'NeuraCLI' "$scratch/help.txt" >/dev/null
  grep -F '  send <message>' "$scratch/help.txt" >/dev/null
  node - "$scratch/catalog.json" <<'JS'
const assert = require('node:assert/strict');
const fs = require('node:fs');
assert.deepEqual(JSON.parse(fs.readFileSync(process.argv[2], 'utf8')), {
  version: '7',
  reference: 'offline-fixture',
  connectors: [{
    id: 'packaged-dispatch',
    label: 'Packaged dispatch fixture',
    description: '',
    required: true,
    requiredEnv: [],
    envSource: 'optional',
  }],
});
JS
  node -p 'JSON.stringify({installedCliSmoke:"passed", ...require(process.argv[1])})' "$scratch/install-identity.json"
fi

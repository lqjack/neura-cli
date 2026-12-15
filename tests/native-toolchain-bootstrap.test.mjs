import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const script = fileURLToPath(new URL('../scripts/bootstrap-native-experiment.sh', import.meta.url));
const linux = { skip: !(process.platform === 'linux' && process.arch === 'x64'), };
const triplet = '1.85.1-x86_64-unknown-linux-gnu';
function run(args, env = process.env) {
  const result = spawnSync('bash', [script, ...args], { encoding: 'utf8', env, timeout: 15000 });
  assert.ifError(result.error);
  return result;
}
function scratch(t) {
  const root = mkdtempSync(join(tmpdir(), 'native-bootstrap-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}
function mockInstalled(state, { rust = '1.85.1', cargo = '1.85.1' } = {}) {
  const proxies = join(state, 'cargo', 'bin');
  const bin = join(state, 'rustup', 'toolchains', triplet, 'bin');
  mkdirSync(proxies, { recursive: true });
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(proxies, 'rustup'), '#!/bin/sh\n' +
    'if [ "$1" = which ]; then printf "%s\\n" "' + bin + '/cargo"; exit 0; fi\n' +
    'test "$1" = run && test "$2" = "' + triplet + '" || exit 2\n' +
    'if [ -n "$CARGO_BUILD_RUSTC" ] && ! { [ "$4" = -V ] && [ "$3" = rustc ]; }; then exit 85; fi\n' +
    'case "$3" in rustc) printf "rustc ' + rust + '\\nhost: x86_64-unknown-linux-gnu\\nrelease: ' + rust + '\\n";; cargo) printf "cargo ' + cargo + ' (fixture)\\n";; *) exit 2;; esac\n',
    { mode: 0o700 });
  writeFileSync(join(bin, 'cargo'), '#!/bin/sh\nprintf "child %s %s\\n" "$1" "$CARGO_NET_OFFLINE"\n',
    { mode: 0o700 });
}

test('help and invalid inputs do not initialize a toolchain', () => {
  assert.equal(run(['--help']).status, 0);
  assert.match(run(['--state', 'relative']).stderr, /must be absolute/);
  assert.match(run(['--']).stderr, /provide a command/);
});
test('empty offline cache fails before installer download and drops the setup lock', linux, t => {
  const state = scratch(t);
  const res = run(['--state', state, '--offline']);
  assert.equal(res.status, 1);
  assert.match(res.stderr, /offline mode: rustup is not cached/);
  assert.equal(existsSync(join(state, '.setup-lock')), false);
});
test('verified synthetic cache runs the child in the pinned toolchain and sanitizes its environment', linux, t => {
  const state = scratch(t);
  mockInstalled(state);
  const res = run(['--state', state, '--offline', '--', 'cargo', '-V'], { ...process.env, CARGO_BUILD_RUSTC: '/not-a-compiler' });
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /child -V true/);
  assert.equal(existsSync(join(state, '.setup-lock')), false);
});
test('wrong cached compiler version cannot launch the child', linux, t => {
  const state = scratch(t);
  mockInstalled(state, { rust: '1.86.0' });
  const res = run(['--state', state, '--offline', '--', 'cargo', '-V']);
  assert.equal(res.status, 1);
  assert.match(res.stderr, /rustc version mismatch/);
  assert.doesNotMatch(res.stdout, /child/);
});
test('cached tooling with ambient Cargo config refuses proof', linux, t => {
  const state = scratch(t);
  mockInstalled(state);
  writeFileSync(join(state, 'cargo', 'config.toml'), '# synthetic incompatible settings\n');
  const res = run(['--state', state, '--offline']);
  assert.equal(res.status, 1);
  assert.match(res.stderr, /contains additional configuration/);
});
test('checksum mismatch does not execute downloaded installer', linux, t => {
  const state = scratch(t), fakeBin = join(state, 'bin');
  mkdirSync(fakeBin);
  const marker = join(state, 'executed');
  writeFileSync(join(fakeBin, 'curl'), '#!/bin/sh\nout=\nwhile [ "$#" -gt 1 ]; do if [ "$1" = "-o" ]; then out="$2"; shift; fi; shift; done\n' +
    'case "$1" in *.sha256) printf "%064d  rustup-init\\n" 0 > "$out";; *) printf "#!/bin/sh\\ntouch %s\\n" "'+marker+'" > "$out";; esac\n',
    { mode: 0o700 });
  const res = run(['--state', state], { ...process.env, PATH: fakeBin + ':' + process.env.PATH });
  assert.equal(res.status, 1);
  assert.match(res.stderr, /checksum mismatch/);
  assert.equal(existsSync(marker), false);
});

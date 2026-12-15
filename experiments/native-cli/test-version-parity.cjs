const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

test('source/installed version drift stops before invoking cargo', { skip: process.platform === 'win32' }, t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neura-parity-drift-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const experiment = path.join(dir, 'experiments', 'native-cli');
  const modules = path.join(dir, 'install', 'node_modules');
  const packageRoot = path.join(modules, '@neuradesk', 'cli');
  const bin = path.join(modules, '.bin', 'neura');
  const entry = path.join(packageRoot, 'bin', 'neura.js');
  const fakeTools = path.join(dir, 'tools');
  for (const loc of [experiment, path.dirname(bin), path.dirname(entry), fakeTools]) {
    fs.mkdirSync(loc, { recursive: true });
  }
  const wrapper = path.join(experiment, 'version-parity.cjs');
  fs.copyFileSync(path.join(__dirname, 'version-parity.cjs'), wrapper);
  const manifest = version => JSON.stringify({ name: '@neuradesk/cli', version });
  fs.writeFileSync(path.join(dir, 'package.json'), manifest('99.0.0'));
  fs.writeFileSync(path.join(packageRoot, 'package.json'), manifest('98.0.0'));
  fs.writeFileSync(entry, '', { mode: 0o755 });
  fs.symlinkSync(entry, bin);
  fs.writeFileSync(path.join(fakeTools, 'cargo'), '#!/bin/sh\necho called > cargo-called\nexit 99\n', { mode: 0o755 });
  const out = spawnSync(process.execPath, [wrapper, bin], {
    cwd: experiment, env: { PATH: fakeTools, HOME: dir }, encoding: 'utf8', timeout: 5000,
  });
  assert.ifError(out.error);
  assert.equal(out.status, 2);
  assert.equal(out.stdout, '');
  assert.match(out.stderr, /source and installed versions differ/);
  assert(!fs.existsSync(path.join(experiment, 'cargo-called')));
});

const { runInNewContext } = require('node:vm');
const wrapperText = fs.readFileSync(path.join(__dirname, 'version-parity.cjs'), 'utf8');
const nativeBin = 'neura-native-experiment';
const experimentRoot = '/repo/experiments/native-cli';
const manifestPath = experimentRoot + '/Cargo.toml';
const stagedTarget = '/isolated/scratch/target';
const flatBin = stagedTarget + '/release/' + nativeBin;
const targetBin = stagedTarget + '/x86_64-unknown-linux-gnu/release/' + nativeBin;
const finished = { reason: 'build-finished', success: true };

function artifact(executable) {
  return {
    reason: 'compiler-artifact', package_id: 'fixture-package-id', manifest_path: manifestPath,
    target: { kind: ['bin'], name: nativeBin }, executable,
  };
}

function replayCargo(records, executable, { alias = null, buildStatus = 0 } = {}) {
  const installedBin = '/fixture/node_modules/.bin/neura';
  const entry = '/fixture/node_modules/@neuradesk/cli/bin/neura.js';
  const seen = [], accepted = [], errors = [];
  let cargoArgs;
  const state = {
    argv: ['node', 'version-parity.cjs', installedBin],
    env: { PATH: '/fixture-tools', CARGO_BUILD_TARGET: 'x86_64-unknown-linux-gnu' },
    platform: 'linux', exitCode: 0,
  };
  const fakeFs = {
    readFileSync(file) {
      assert(['/repo/package.json', '/fixture/node_modules/@neuradesk/cli/package.json'].includes(file));
      return Buffer.from('{"name":"@neuradesk/cli","version":"0.1.2"}');
    },
    realpathSync(file) {
      assert([installedBin, entry, manifestPath, '/isolated/scratch', stagedTarget, executable].includes(file));
      return file === installedBin ? entry : file === executable && alias !== null ? alias : file;
    },
    mkdtempSync() { return '/isolated/scratch'; },
    lstatSync(file) {
      assert.equal(file, executable);
      return { isFile: () => true };
    },
    rmSync(file) { assert.equal(file, '/isolated/scratch'); },
  };
  runInNewContext(wrapperText, {
    require(name) {
      if (name === 'node:assert/strict') return assert;
      if (name === 'node:fs') return fakeFs;
      if (name === 'node:os') return { tmpdir: () => '/isolated' };
      if (name === 'node:path') return path.posix;
      assert.equal(name, 'node:child_process');
      return { spawnSync(file, args, opts) {
        if (file === 'cargo') {
          cargoArgs = [...args];
          assert.equal(opts.env.CARGO_TARGET_DIR, stagedTarget);
          assert.equal(opts.env.NEURA_NATIVE_PACKAGE_VERSION_LINE, '0.1.2\n');
          return { status: buildStatus, stdout: Buffer.isBuffer(records) ? records :
            Buffer.from(records.map(record => typeof record === 'string' ? record : JSON.stringify(record)).join('\n') + '\n') };
        }
        seen.push(file);
        assert.deepEqual([...args], ['--version']);
        if (file !== installedBin && file !== executable) {
          return { error: Object.assign(Error('synthetic executable not found'), { code: 'ENOENT' }) };
        }
        return { status: 0, stdout: Buffer.from('0.1.2\n'), stderr: Buffer.alloc(0) };
      } };
    },
    __dirname: experimentRoot, Buffer, TextDecoder, process: state,
    console: { log: msg => accepted.push(msg), error: msg => errors.push(msg) },
  }, { timeout: 1000 });
  return { status: state.exitCode, seen, accepted, errors, cargoArgs };
}

test('version parity executes only the exact Cargo-reported host executable', () => {
  for (const binary of [targetBin, flatBin]) {
    const unrelated = { ...artifact(null), manifest_path: '/repo/other/Cargo.toml',
      target: { kind: ['lib'], name: 'other' } };
    const out = replayCargo([unrelated, artifact(binary), finished], binary);
    assert.equal(out.status, 0, out.errors.join('\n'));
    assert.equal(out.seen[1], binary);
    assert.deepEqual(out.accepted, ['Offline --version parity: 0.1.2']);
    assert.deepEqual(out.cargoArgs, [
      'build', '--manifest-path', manifestPath, '--package', nativeBin, '--bin', nativeBin,
      '--target-dir', stagedTarget, '--release', '--locked', '--offline', '--message-format=json',
    ]);
  }
});

test('version parity does not launch a fallback when Cargo evidence is missing or invalid', () => {
  const outside = '/isolated/elsewhere/' + nativeBin;
  for (const [label, records, expected, opts] of [
    ['no intended artifact', [finished], /exactly one/, {}],
    ['duplicate intended artifacts', [artifact(flatBin), artifact(flatBin), finished], /exactly one/, {}],
    ['same name from different package', [{ ...artifact(flatBin), manifest_path: '/repo/other/Cargo.toml' }, finished], /exactly one/, {}],
    ['null intended executable', [artifact(null), finished], /did not report an executable/, {}],
    ['invalid JSON', ['{', finished], /malformed Cargo JSON/, {}],
    ['invalid UTF-8', Buffer.from([0xff, 0x0a]), /encoded data/, {}],
    ['malformed artifact', [{ ...artifact(flatBin), target: null }, finished], /malformed Cargo compiler artifact/, {}],
    ['relative executable', [artifact('target/release/' + nativeBin), finished], /malformed Cargo compiler artifact/, {}],
    ['missing completion', [artifact(flatBin)], /missing the final success/, {}],
    ['contradictory completion', [artifact(flatBin), { ...finished, success: false }], /did not report a successful build/, {}],
    ['artifact after completion', [finished, artifact(flatBin)], /malformed Cargo build message sequence/, {}],
    ['outside target', [artifact(outside), finished], /outside the disposable target/, {}],
    ['aliased executable', [artifact(flatBin), finished], /not a regular file in the disposable target/, { alias: outside }],
    ['build failure', [artifact(flatBin), finished], /offline Cargo build/, { buildStatus: 1 }],
  ]) {
    // A flat executable is intentionally available: the match must come from
    // this Cargo invocation's evidence, never from a guessed default path.
    const out = replayCargo(records, flatBin, opts);
    assert.equal(out.status, 2, label);
    assert.equal(out.seen.length, 1, label);
    assert.deepEqual(out.accepted, [], label);
    assert.match(out.errors[0], expected, label);
  }
});

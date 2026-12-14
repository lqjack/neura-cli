#!/usr/bin/env node
// Opt-in offline build and parity check; no publishing or registry access.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

function run(command, args, options) {
  const out = spawnSync(command, args, options);
  if (out.error) throw out.error;
  return out;
}
function manifest(filename) {
  const bytes = fs.readFileSync(filename);
  const value = JSON.parse(bytes);
  assert.equal(value.name, '@neuradesk/cli');
  assert.equal(typeof value.version, 'string');
  assert.match(value.version, /^[0-9]+\.[0-9]+\.[0-9]+(?:[-+][0-9A-Za-z.+-]+)?$/);
  return { bytes, version: value.version };
}
function parity(bin, expected, cwd) {
  const out = run(bin, ['--version'], {
    cwd, env: { PATH: process.env.PATH, HOME: cwd, LC_ALL: 'C' }, timeout: 5000,
  });
  assert.equal(out.status, 0, 'version exit status');
  assert.deepEqual(out.stdout, Buffer.from(expected), 'version stdout');
  assert.deepEqual(out.stderr, Buffer.alloc(0), 'version stderr');
}
function main() {
  assert.equal(process.argv.length, 3, 'usage: node version-parity.cjs /absolute/prefix/node_modules/.bin/neura');
  const input = process.argv[2];
  assert(path.isAbsolute(input));
  const bin = path.normalize(input);
  assert.equal(path.basename(bin), 'neura');
  assert.equal(path.basename(path.dirname(bin)), '.bin');
  const installed = path.join(path.dirname(path.dirname(bin)), '@neuradesk', 'cli');
  const entry = path.join(installed, 'bin', 'neura.js');
  assert.equal(fs.realpathSync(bin), fs.realpathSync(entry));
  const sourceFile = path.resolve(__dirname, '../../package.json');
  const installedFile = path.join(installed, 'package.json');
  const source = manifest(sourceFile);
  const copy = manifest(installedFile);
  assert.equal(copy.version, source.version, 'source and installed versions differ');
  const expected = source.version + '\n';
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'neura-version-parity-'));
  try {
    parity(bin, expected, scratch);
    const target = path.join(scratch, 'target');
    const out = run('cargo', ['build', '--release', '--locked', '--offline'], {
      cwd: __dirname, stdio: 'inherit',
      env: { ...process.env, CARGO_TARGET_DIR: target, NEURA_NATIVE_PACKAGE_VERSION_LINE: expected },
    });
    assert.equal(out.status, 0, 'offline Cargo build');
    const native = path.join(target, 'release', 'neura-native-experiment' + (process.platform === 'win32' ? '.exe' : ''));
    parity(native, expected, scratch);
    assert.deepEqual(fs.readFileSync(sourceFile), source.bytes);
    assert.deepEqual(fs.readFileSync(installedFile), copy.bytes);
    assert.equal(fs.realpathSync(bin), fs.realpathSync(entry));
    console.log('Offline --version parity: ' + source.version);
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}
try { main(); } catch (err) {
  console.error(err.message);
  process.exitCode = 2;
}

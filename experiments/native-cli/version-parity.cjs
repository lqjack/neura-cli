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
const NATIVE_BIN = 'neura-native-experiment';

function cargoExecutable(stdout, manifestPath, targetDir) {
  const lines = new TextDecoder('utf-8', { fatal: true }).decode(stdout).split(/\r?\n/);
  const executables = [];
  let finished = false;
  for (const line of lines) {
    if (!line.trim()) continue;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      throw Error('malformed Cargo JSON build output');
    }
    assert(msg && typeof msg === 'object' && !Array.isArray(msg) &&
      typeof msg.reason === 'string' && !finished, 'malformed Cargo build message sequence');
    if (msg.reason === 'build-finished') {
      assert(msg.success === true, 'Cargo did not report a successful build');
      finished = true;
    } else if (msg.reason === 'compiler-artifact') {
      assert(typeof msg.package_id === 'string' && msg.package_id &&
        typeof msg.manifest_path === 'string' && path.isAbsolute(msg.manifest_path) &&
        typeof msg.target?.name === 'string' && Array.isArray(msg.target.kind) &&
        msg.target.kind.length > 0 && msg.target.kind.every(kind => typeof kind === 'string') &&
        (msg.executable === null || (typeof msg.executable === 'string' && path.isAbsolute(msg.executable))),
      'malformed Cargo compiler artifact');
      if (path.normalize(msg.manifest_path) !== manifestPath ||
          msg.target.name !== NATIVE_BIN || msg.target.kind.length !== 1 || msg.target.kind[0] !== 'bin') continue;
      assert(msg.executable !== null, 'Cargo did not report an executable for the intended bin');
      executables.push(path.normalize(msg.executable));
    }
  }
  assert(finished, 'Cargo build output is missing the final success message');
  assert(executables.length === 1, 'Cargo must report exactly one intended executable');
  const executable = executables[0];
  const local = path.relative(targetDir, executable);
  assert(local && local !== '..' && !local.startsWith('..' + path.sep) && !path.isAbsolute(local) &&
    path.basename(executable) === NATIVE_BIN + (process.platform === 'win32' ? '.exe' : ''),
  'Cargo executable is outside the disposable target or has the wrong name');
  assert(fs.realpathSync(targetDir) === targetDir && fs.lstatSync(executable).isFile() &&
    fs.realpathSync(executable) === executable, 'Cargo executable is not a regular file in the disposable target');
  return executable;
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
  const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'neura-version-parity-')));
  try {
    parity(bin, expected, scratch);
    const target = path.join(scratch, 'target');
    const cargoManifest = fs.realpathSync(path.join(__dirname, 'Cargo.toml'));
    const out = run('cargo', [
      'build', '--manifest-path', cargoManifest, '--package', NATIVE_BIN, '--bin', NATIVE_BIN,
      '--target-dir', target, '--release', '--locked', '--offline', '--message-format=json',
    ], {
      cwd: __dirname, stdio: ['ignore', 'pipe', 'inherit'],
      env: { ...process.env, CARGO_TARGET_DIR: target, NEURA_NATIVE_PACKAGE_VERSION_LINE: expected },
    });
    assert.equal(out.status, 0, 'offline Cargo build');
    parity(cargoExecutable(out.stdout, cargoManifest, target), expected, scratch);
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

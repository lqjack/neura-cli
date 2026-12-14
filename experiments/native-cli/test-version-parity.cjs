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

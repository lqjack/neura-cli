import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';

const verifier = new URL('../scripts/verify-gateway-migration-package.sh', import.meta.url);
const identity = { name: '@neuradesk/cli', version: '0.1.2' };

function replay(t, mutate) {
  const root = mkdtempSync(join(tmpdir(), 'cli-root-identity-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const scripts = join(root, 'scripts');
  const path = join(root, 'bin');
  mkdirSync(scripts);
  mkdirSync(path);
  const script = join(scripts, 'verify-gateway-migration-package.sh');
  copyFileSync(verifier, script);
  const marker = join(root, 'npm-ran');
  writeFileSync(join(path, 'npm'), '#!/bin/sh\n: > "$NPM_SENTINEL"\nexit 47\n', { mode: 0o700 });
  const manifest = { ...identity, bin: { neura: 'bin/neura.js' } };
  const lock = { ...identity, packages: { '': { ...identity } } };
  mutate(lock, manifest);
  writeFileSync(join(root, 'package.json'), JSON.stringify(manifest));
  writeFileSync(join(root, 'package-lock.json'), JSON.stringify(lock));
  const result = spawnSync('bash', [script], {
    cwd: root, encoding: 'utf8', env: { ...process.env, PATH: path + delimiter + process.env.PATH, NPM_SENTINEL: marker },
  });
  assert.ifError(result.error);
  return { result, reachedNpm: existsSync(marker) };
}

for (const [label, mutate] of [
  ['top-level version', lock => { lock.version = '0.1.1'; }],
  ['root package version', lock => { lock.packages[''].version = '0.1.1'; }],
  ['top-level name', lock => { lock.name = 'other-package'; }],
  ['root package name', lock => { lock.packages[''].name = 'other-package'; }],
  ['missing root record', lock => { delete lock.packages['']; }],
]) {
  test(`refuses a mismatched ${label} before invoking npm`, t => {
    const { result, reachedNpm } = replay(t, mutate);
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, /npm lock root identity does not match package.json/);
    assert.equal(reachedNpm, false);
  });
}

test('matching identity reaches the existing offline pack step', t => {
  const { result, reachedNpm } = replay(t, () => {});
  assert.equal(result.status, 47, result.stderr);
  assert.equal(reachedNpm, true);
});

for (const [label, mutate] of [
  ['missing bin mapping', manifest => { delete manifest.bin; }],
  ['renamed executable', manifest => { manifest.bin = { launcher: 'bin/neura.js' }; }],
  ['wrong executable path', manifest => { manifest.bin.neura = 'bin/other.js'; }],
]) {
  test(`refuses a ${label} before invoking npm`, t => {
    const { result, reachedNpm } = replay(t, (_lock, manifest) => mutate(manifest));
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, /package.json must expose the neura launcher at bin\/neura.js/);
    assert.equal(reachedNpm, false);
  });
}

test('explicit relative launcher path reaches offline pack', t => {
  const { result, reachedNpm } = replay(t, (_lock, manifest) => {
    manifest.bin.neura = './bin/neura.js';
  });
  assert.equal(result.status, 47, result.stderr);
  assert.equal(reachedNpm, true);
});

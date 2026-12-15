import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const fixture = fileURLToPath(new URL('../scripts/stage-locked-cli-deps.mjs', import.meta.url));
const bun = process.env.BUN_BIN || 'bun';
const pin = text => 'sha512-' + createHash('sha512').update(text).digest('base64');
const setup = t => {
  const root = mkdtempSync(join(tmpdir(), 'cli-input-pins-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dependencies = { dotenv: '^16.6.1', yaml: '^2.8.0' };
  writeFileSync(join(root, 'package.json'), JSON.stringify({ dependencies }));
  const lock = { packages: {
    '': { dependencies },
    'node_modules/dotenv': { version: '16.6.1', integrity: pin('fixture one') },
    'node_modules/yaml': { version: '2.9.0', integrity: pin('fixture two') },
  } };
  const bunLock = {
    lockfileVersion: 1, configVersion: 1,
    workspaces: { '': { dependencies: { ...dependencies } } },
    packages: {
      yaml: ['yaml@2.9.0', '', {}, pin('fixture two')],
      dotenv: ['dotenv@16.6.1', '', {}, pin('fixture one')],
    },
  };
  const updateBunLock = () => writeFileSync(join(root, 'bun.lock'),
    '// Local synthetic lock fixture\n' + JSON.stringify(bunLock).replace(/}$/, ',}'));
  updateBunLock();
  const archive = (name, bytes) => {
    const path = join(root, name);
    writeFileSync(path, bytes);
    return path;
  };
  const a = archive('one unused name.tgz', 'fixture one');
  const b = archive('another name.tgz', 'fixture two');
  const stage = join(root, 'destination');
  const updateLock = () => writeFileSync(join(root, 'package-lock.json'), JSON.stringify(lock));
  updateLock();
  return { a, b, stage, archive, lock, updateLock, bunLock, updateBunLock, root, verify: (...inputs) => spawnSync(bun, [fixture, root, stage, ...inputs], { encoding: 'utf8' }) };
};

test('stages exactly the pinned bytes regardless of filenames or order', t => {
  const { a, b, stage, verify } = setup(t);
  const r = verify(b, a);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(readFileSync(join(stage, 'dependency-0.tgz'), 'utf8'), 'fixture two');
  assert.equal(readFileSync(join(stage, 'dependency-1.tgz'), 'utf8'), 'fixture one');
});

test('rejects an ordinary corrupted local fixture', t => {
  const { a, b, verify } = setup(t);
  writeFileSync(b, 'fixture truncated');
  const r = verify(a, b);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /does not match .*SHA-512 lock pin/);
});

test('rejects missing or duplicated inputs', async t => {
  await t.test('missing', t => {
    const { a, verify } = setup(t);
    assert.match(verify(a).stderr, /one locally verified tarball/);
  });
  await t.test('duplicate', t => {
    const { a, verify } = setup(t);
    assert.match(verify(a, a).stderr, /does not match .*SHA-512 lock pin/);
  });
});

test('rejects inconsistent package metadata before staging', t => {
  const { a, b, lock, updateLock, verify } = setup(t);
  lock.packages[''].dependencies.yaml = '^2.9.0';
  updateLock();
  assert.match(verify(a, b).stderr, /inconsistent SHA-512 lock pin for yaml/);
});

test('rejects Bun-only dependency drift before staging any bytes', t => {
  for (const change of [
    lock => { lock.workspaces[''].dependencies.yaml = '^2.9.0'; },
    lock => { lock.packages.yaml[0] = 'yaml@2.9.1'; },
    lock => { lock.packages.yaml[3] = pin('other fixture'); },
    lock => { delete lock.packages.yaml; },
  ]) {
    const { a, b, stage, bunLock, updateBunLock, verify } = setup(t);
    change(bunLock);
    updateBunLock();
    const result = verify(a, b);
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, /Bun lock disagrees with npm lock for yaml/);
    assert.equal(existsSync(stage), false);
  }
});

test('rejects unsupported or malformed Bun lockfiles before staging', t => {
  const first = setup(t);
  first.bunLock.lockfileVersion = 99;
  first.updateBunLock();
  const second = setup(t);
  writeFileSync(join(second.root, 'bun.lock'), 'not JSONC');
  const third = setup(t);
  rmSync(join(third.root, 'bun.lock'));
  for (const { a, b, stage, verify } of [first, second, third]) {
    const result = verify(a, b);
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, /Cannot read supported Bun JSONC lockfile/);
    assert.equal(existsSync(stage), false);
  }
});

test('rejects extra npm root direct members before staging any bytes', t => {
  const { a, b, stage, lock, updateLock, verify } = setup(t);
  lock.packages[''].dependencies.extra = '^1.0.0';
  lock.packages['node_modules/extra'] = { version: '1.0.0', integrity: pin('extra fixture') };
  updateLock();
  const result = verify(a, b);
  assert.equal(result.status, 2, result.stderr);
  assert.match(result.stderr, /npm lock declares unexpected direct dependencies/);
  assert.equal(existsSync(stage), false);
});

test('does not treat a non-root npm package entry as a direct dependency', t => {
  const { a, b, stage, lock, updateLock, verify } = setup(t);
  lock.packages['node_modules/extra'] = { version: '1.0.0', integrity: pin('extra fixture') };
  updateLock();
  const result = verify(a, b);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(join(stage, 'dependency-0.tgz'), 'utf8'), 'fixture one');
  assert.equal(readFileSync(join(stage, 'dependency-1.tgz'), 'utf8'), 'fixture two');
});

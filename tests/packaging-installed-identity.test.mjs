import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const verifier = fileURLToPath(new URL('../scripts/verify-installed-cli-identity.mjs', import.meta.url));
const fixture = Buffer.from('synthetic staged archive bytes, not an npm artifact');
const identity = { name: '@neuradesk/cli', version: '0.1.2',
                   digest: createHash('sha256').update(fixture).digest('hex') };

for (const fault of [null, 'installed version', 'launcher', 'archive', 'installed root']) {
  test(`bind the offline smoke identity: ${fault ?? 'matched'}`, {skip: process.platform === 'win32'}, () => {
    const scratch = mkdtempSync(join(tmpdir(), 'neura-installed-identity-'));
    try {
      const prefix = join(scratch, 'install');
      const modules = join(prefix, 'node_modules');
      const installed = join(modules, '@neuradesk', 'cli');
      const actual = fault === 'installed root' ? join(scratch, 'outside') : installed;
      const bin = join(modules, '.bin');
      mkdirSync(join(actual, 'bin'), { recursive: true });
      mkdirSync(bin, { recursive: true });
      if (actual !== installed) {
        mkdirSync(join(modules, '@neuradesk'));
        symlinkSync(actual, installed);
      }
      const manifest = { name: identity.name, version: fault === 'installed version' ? '0.1.1' : identity.version,
                         bin: { neura: './bin/neura.js' } };
      writeFileSync(join(actual, 'package.json'), JSON.stringify(manifest));
      writeFileSync(join(actual, 'bin', 'neura.js'), 'throw Error("fixture must not execute");');
      const alternate = join(scratch, 'alternate.js');
      writeFileSync(alternate, 'throw Error("fixture must not execute");');
      symlinkSync(fault === 'launcher' ? alternate : join(installed, 'bin', 'neura.js'), join(bin, 'neura'));
      const archive = join(scratch, 'staged.tgz');
      writeFileSync(archive, fault === 'archive' ? 'changed' : fixture);
      const run = spawnSync(process.execPath, [verifier, prefix, archive, JSON.stringify(identity)],
                            { encoding: 'utf8', timeout: 5000 });
      assert.ifError(run.error);
      if (!fault) {
        assert.equal(run.status, 0, run.stderr);
        assert.deepEqual(JSON.parse(run.stdout), identity);
      } else {
        const reason = { 'installed version': 'manifest identity', launcher: 'does not resolve',
                         archive: 'does not match the pack receipt', 'installed root': 'unexpected installed CLI package path' };
        assert.notEqual(run.status, 0);
        assert.equal(run.stdout, '');
        assert.ok(run.stderr.includes(reason[fault]), run.stderr);
      }
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });
}

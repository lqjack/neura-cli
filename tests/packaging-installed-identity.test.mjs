import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const verifier = fileURLToPath(new URL('../scripts/verify-installed-cli-identity.mjs', import.meta.url));

for (const fault of [null, 'installed version', 'launcher', 'non-executable launcher', 'archive', 'installed root', 'manifest byte drift', 'bin/neura.js', 'src/cli.ts']) {
  test(`bind the offline smoke identity: ${fault ?? 'matched'}`, {skip: process.platform === 'win32'}, () => {
    const scratch = mkdtempSync(join(tmpdir(), 'neura-installed-identity-'));
    try {
      const pkg = join(scratch, 'source');
      const prefix = join(scratch, 'install');
      const installed = join(prefix, 'node_modules', '@neuradesk', 'cli');
      const bin = join(prefix, 'node_modules', '.bin', 'neura');
      const name = '@neuradesk/cli';
      const version = '0.1.2';
      const manifest = { name, version, bin: { neura: './bin/neura.js' } };
      mkdirSync(join(pkg, 'bin'), { recursive: true });
      mkdirSync(join(pkg, 'src'));
      mkdirSync(prefix);
      writeFileSync(join(pkg, 'package.json'), JSON.stringify(manifest));
      writeFileSync(join(pkg, 'bin', 'neura.js'),
                    '#!/usr/bin/env node\nconsole.log(require("../package.json").version);\n', { mode: 0o755 });
      writeFileSync(join(pkg, 'src', 'cli.ts'), 'export const fixture = true;\n');

      const env = { PATH: process.env.PATH, HOME: scratch, npm_config_cache: join(scratch, 'npm-cache') };
      const npm = (args, cwd) => {
        const run = spawnSync('npm', args, { cwd, env, encoding: 'utf8', timeout: 5000 });
        assert.ifError(run.error);
        assert.equal(run.status, 0, run.stderr);
        return run.stdout;
      };
      const [{ filename }] = JSON.parse(npm(['pack', '--offline', '--ignore-scripts', '--json',
                                             '--pack-destination', scratch], pkg));
      const archive = join(scratch, filename);
      const digest = createHash('sha256').update(readFileSync(archive)).digest('hex');
      npm(['--prefix', prefix, 'install', '--offline', '--ignore-scripts', '--no-audit',
           '--no-fund', '--no-package-lock', archive], scratch);

      if (fault === 'installed root') {
        const outside = join(scratch, 'outside');
        renameSync(installed, outside);
        symlinkSync(outside, installed);
      } else if (fault === 'installed version') {
        writeFileSync(join(installed, 'package.json'), JSON.stringify({ ...manifest, version: '0.1.1' }));
      } else if (fault === 'manifest byte drift') {
        writeFileSync(join(installed, 'package.json'), JSON.stringify({ ...manifest, type: 'module' }));
        const changed = spawnSync(bin, [], { cwd: scratch, env, encoding: 'utf8', timeout: 5000 });
        assert.ifError(changed.error);
        assert.notEqual(changed.status, 0);
        assert.equal(changed.stdout, '');
        assert.match(changed.stderr, /require is not defined in ES module scope/);
      } else if (fault === 'launcher') {
        rmSync(bin);
        symlinkSync(join(pkg, 'bin', 'neura.js'), bin);
      } else if (fault === 'non-executable launcher') {
        chmodSync(join(installed, 'bin', 'neura.js'), 0o644);
        const blocked = spawnSync(bin, [], { cwd: scratch, env, encoding: 'utf8', timeout: 5000 });
        assert.equal(blocked.error?.code, 'EACCES');
        assert.equal(blocked.status, null);
      } else if (fault === 'archive') {
        writeFileSync(archive, 'changed');
      } else if (fault) {
        writeFileSync(join(installed, fault), '// stale local fixture bytes\n');
      }

      const identity = { name, version, digest };
      const run = spawnSync(process.execPath, [verifier, prefix, archive, JSON.stringify(identity)],
                            { encoding: 'utf8', timeout: 5000 });
      assert.ifError(run.error);
      if (!fault) {
        assert.equal(run.status, 0, run.stderr);
        assert.deepEqual(JSON.parse(run.stdout), identity);
        // The real npm-installed link launches only after verification. The fixture does not need Bun.
        const launched = spawnSync(bin, [], { cwd: scratch, env, encoding: 'utf8', timeout: 5000 });
        assert.ifError(launched.error);
        assert.equal(launched.status, 0, launched.stderr);
        assert.equal(launched.stderr, '');
        assert.equal(launched.stdout, version + '\n');
      } else {
        const reason = { 'installed version': 'manifest identity', launcher: 'does not resolve',
                         'non-executable launcher': 'installed neura launcher is not executable',
                         archive: 'does not match the pack receipt', 'installed root': 'unexpected installed CLI package path',
                         'manifest byte drift': 'installed CLI entry differs from the staged archive: package.json',
                         'bin/neura.js': 'installed CLI entry differs from the staged archive: bin/neura.js',
                         'src/cli.ts': 'installed CLI entry differs from the staged archive: src/cli.ts' };
        assert.notEqual(run.status, 0);
        assert.equal(run.stdout, '');
        assert.ok(run.stderr.includes(reason[fault]), run.stderr);
      }
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });
}

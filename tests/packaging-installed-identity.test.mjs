import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { chmodSync, constants, copyFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const verifier = fileURLToPath(new URL('../scripts/verify-installed-cli-identity.mjs', import.meta.url));

const extraRuntime = ['bin/dispatch-helper.js', 'src/lib/neura-cli/dispatcher-fixture.ts'];
const unchangedRuntime = ['docs/guide.md'];
const utf8Runtime = 'src/lib/neura-cli/协作 标记.ts';
const utf8Cases = ['matching UTF-8 runtime file', 'stale UTF-8 runtime file',
                   'matching UTF-8 runtime with caller tar quoting', 'stale UTF-8 runtime with caller tar quoting'];
const tarQuotingCases = utf8Cases.slice(2);
const matchingUtf8Cases = new Set(utf8Cases.filter(fault => fault.startsWith('matching')));
const leftoverRuntime = ['bin/retired-fixture.js', 'src/retired-fixture.ts', 'src/previous-version/nested/leftover.txt'];
const extraDocumentation = 'docs/extra-local-note.md';
const manifestFaults = ['missing pack inventory', 'incomplete pack inventory', 'mismatched pack inventory', 'duplicate pack inventory',
                        'same-size stale runtime inventory'];


const name = '@neuradesk/cli';
const version = '0.1.2';
const manifest = { name, version, bin: { neura: './bin/neura.js' } };
const archiveFixtures = new Map();

const isolatedEnv = scratch => ({
  PATH: process.env.PATH, HOME: scratch, npm_config_cache: join(scratch, 'npm-cache'),
});
function npm(args, cwd, env) {
  const run = spawnSync('npm', args, { cwd, env, encoding: 'utf8', timeout: 5000 });
  assert.ifError(run.error);
  assert.equal(run.status, 0, run.stderr);
  return run.stdout;
}

function packageFixture(headerless, withUtf8) {
  const key = JSON.stringify([headerless, withUtf8]);
  const cached = archiveFixtures.get(key);
  if (cached) return cached;
  const scratch = mkdtempSync(join(tmpdir(), 'neura-packed-identity-fixture-'));
  try {
    const pkg = join(scratch, 'source');
    mkdirSync(join(pkg, 'bin'), { recursive: true });
    mkdirSync(join(pkg, 'src', 'lib', 'neura-cli'), { recursive: true });
    mkdirSync(join(pkg, 'docs'));
    writeFileSync(join(pkg, 'package.json'), JSON.stringify(manifest));
    const header = headerless ? '' : '#!/usr/bin/env node\n';
    writeFileSync(join(pkg, 'bin', 'neura.js'),
                  header + 'console.log(require("../package.json").version);\n', { mode: 0o755 });
    writeFileSync(join(pkg, 'src', 'cli.ts'), 'export const fixture = true;\n');
    writeFileSync(join(pkg, 'src', 'load-env.ts'), 'import "./lib/neura-cli/load-cli-env";\n');
    writeFileSync(join(pkg, 'src', 'lib', 'neura-cli', 'load-cli-env.ts'), 'export const local = true;\n');
    writeFileSync(join(pkg, 'tsconfig.json'), JSON.stringify({
      compilerOptions: { baseUrl: '.', paths: { '@/*': ['./src/*'] } },
    }));
    for (const path of [...extraRuntime, ...unchangedRuntime]) {
      writeFileSync(join(pkg, path), '// packed local fixture bytes\n');
    }
    if (withUtf8) writeFileSync(join(pkg, utf8Runtime), 'export const fixture = true;\n');
    const pack = JSON.parse(npm(['pack', '--offline', '--ignore-scripts', '--json',
                                 '--pack-destination', scratch], pkg, isolatedEnv(scratch)));
    const archive = join(scratch, pack[0].filename);
    const digest = createHash('sha256').update(readFileSync(archive)).digest('hex');
    const fixture = { scratch, pkg, pack, archive, digest };
    archiveFixtures.set(key, fixture);
    return fixture;
  } catch (error) {
    rmSync(scratch, { recursive: true, force: true });
    throw error;
  }
}

after(() => {
  for (const fixture of archiveFixtures.values()) {
    rmSync(fixture.scratch, { recursive: true, force: true });
  }
});

for (const fault of [null, 'installed version', 'launcher', 'missing launcher', 'dangling launcher', 'archive', 'launcher mode', 'launcher header', 'installed root', 'manifest byte drift', 'bin/neura.js', 'src/cli.ts', 'src/load-env.ts', 'src/lib/neura-cli/load-cli-env.ts', 'tsconfig.json', ...extraRuntime, 'missing runtime file', ...leftoverRuntime, extraDocumentation, ...unchangedRuntime, ...manifestFaults, ...utf8Cases]) {
  const withUtf8 = utf8Cases.includes(fault);
  test(`bind the offline smoke identity: ${fault ?? 'matched'}`, {
    skip: process.platform === 'win32' || (withUtf8 && process.platform !== 'linux'),
  }, () => {
    const scratch = mkdtempSync(join(tmpdir(), 'neura-installed-identity-'));
    try {
      const prefix = join(scratch, 'install');
      const installed = join(prefix, 'node_modules', '@neuradesk', 'cli');
      const bin = join(prefix, 'node_modules', '.bin', 'neura');
      const seed = packageFixture(fault === 'launcher header', withUtf8);
      const pack = structuredClone(seed.pack);
      const archive = join(scratch, pack[0].filename);
      // Every case installs via npm in a fresh prefix. Only immutable pack
      // input is reused: changing files, archive bytes or inventory cannot
      // mutate either fixture or the results of a later case.
      copyFileSync(seed.archive, archive, constants.COPYFILE_EXCL);
      const packedFileCount = pack[0].files.length;
      const digest = createHash('sha256').update(readFileSync(archive)).digest('hex');
      assert.equal(digest, seed.digest);
      mkdirSync(prefix);
      const env = isolatedEnv(scratch);
      npm(['--prefix', prefix, 'install', '--offline', '--ignore-scripts', '--no-audit',
           '--no-fund', '--no-package-lock', archive], scratch, env);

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
        symlinkSync(join(seed.pkg, 'bin', 'neura.js'), bin);
      } else if (fault === 'missing launcher' || fault === 'dangling launcher') {
        rmSync(bin);
        if (fault === 'dangling launcher') symlinkSync(join(scratch, 'not-installed'), bin);
        const launched = spawnSync(bin, [], { cwd: scratch, env, encoding: 'utf8', timeout: 5000 });
        assert.equal(launched.error?.code, 'ENOENT');
        assert.equal(launched.stdout ?? '', '');
      } else if (fault === 'launcher mode') {
        chmodSync(join(installed, 'bin', 'neura.js'), 0o644);
        const denied = spawnSync(bin, [], { cwd: scratch, env, encoding: 'utf8', timeout: 5000 });
        assert.equal(denied.error?.code, 'EACCES');
      } else if (fault === 'launcher header') {
        // The correctly installed JavaScript works under Node, but not as the npm bin.
        const interpreted = spawnSync(process.execPath, [bin], { cwd: scratch, env, encoding: 'utf8', timeout: 5000 });
        assert.ifError(interpreted.error);
        assert.equal(interpreted.status, 0, interpreted.stderr);
        assert.equal(interpreted.stdout, version + '\n');
        const launched = spawnSync(bin, [], { cwd: scratch, env, encoding: 'utf8', timeout: 5000 });
        assert.ok(launched.error || launched.status !== 0);
        assert.equal(launched.stdout, '');
      } else if (fault === 'tsconfig.json') {
        writeFileSync(join(installed, fault), '{}\n');
      } else if (fault === 'archive') {
        writeFileSync(archive, 'changed');
        assert.equal(createHash('sha256').update(readFileSync(seed.archive)).digest('hex'), digest);
      } else if (fault === 'missing runtime file') {
        rmSync(join(installed, extraRuntime[1]));
      } else if (leftoverRuntime.includes(fault) || fault === extraDocumentation) {
        const remaining = join(installed, fault);
        mkdirSync(dirname(remaining), { recursive: true });
        writeFileSync(remaining, 'leftover test file\n');
      } else if (withUtf8 && !matchingUtf8Cases.has(fault)) {
        writeFileSync(join(installed, utf8Runtime), '// stale local fixture bytes\n');
      } else if (fault && !manifestFaults.includes(fault) && !withUtf8) {
        writeFileSync(join(installed, fault), '// stale local fixture bytes\n');
      }

      if (fault === 'incomplete pack inventory') pack[0].files.pop();
      if (fault === 'mismatched pack inventory') pack[0].integrity = 'sha512-test-mismatch';
      if (fault === 'duplicate pack inventory') pack[0].files[1] = pack[0].files[0];
      if (fault === 'same-size stale runtime inventory') {
        const runtime = pack[0].files.find(file => file.path === extraRuntime[0]);
        assert.ok(runtime);
        runtime.path = 'docs/stale-index-entry.md';
      }
      const inventory = join(scratch, 'result.json');
      if (fault !== 'missing pack inventory') writeFileSync(inventory, JSON.stringify(pack));
      const identity = { name, version, digest };
      const receipt = { ...identity, files: packedFileCount };
      const run = spawnSync(process.execPath, [verifier, prefix, archive, JSON.stringify(receipt), inventory],
                            { encoding: 'utf8', timeout: 5000,
                              env: withUtf8 ? { ...env, LC_ALL: 'C',
                                ...(tarQuotingCases.includes(fault) ? { TAR_OPTIONS: '--quoting-style=shell-always' } : {}),
                              } : process.env });
      assert.ifError(run.error);
      if (!fault || unchangedRuntime.includes(fault) || fault === extraDocumentation || matchingUtf8Cases.has(fault)) {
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
                         'missing launcher': 'installed neura launcher is missing or has a broken link',
                         'dangling launcher': 'installed neura launcher is missing or has a broken link',
                         archive: 'does not match the pack receipt', 'launcher mode': 'installed neura launcher is not executable', 'installed root': 'unexpected installed CLI package path',
                         'launcher header': 'installed neura launcher is missing its Node interpreter line',
                         'manifest byte drift': 'installed CLI entry differs from the staged archive: package.json',
                         'bin/neura.js': 'installed CLI entry differs from the staged archive: bin/neura.js',
                         'src/cli.ts': 'installed CLI entry differs from the staged archive: src/cli.ts',
                         'src/load-env.ts': 'installed CLI entry differs from the staged archive: src/load-env.ts',
                         'src/lib/neura-cli/load-cli-env.ts': 'installed CLI entry differs from the staged archive: src/lib/neura-cli/load-cli-env.ts',
                         'tsconfig.json': 'installed CLI entry differs from the staged archive: tsconfig.json',
                         'bin/dispatch-helper.js': 'installed CLI entry differs from the staged archive: bin/dispatch-helper.js',
                         'src/lib/neura-cli/dispatcher-fixture.ts': 'installed CLI entry differs from the staged archive: src/lib/neura-cli/dispatcher-fixture.ts',
                         'missing runtime file': 'installed CLI entry differs from the staged archive: src/lib/neura-cli/dispatcher-fixture.ts',
                         ...Object.fromEntries(leftoverRuntime.map(entry => [
                           entry, 'installed CLI has an extra runtime entry not in the staged archive: ' + entry,
                         ])),
                         'missing pack inventory': 'npm pack inventory is unavailable',
                         'incomplete pack inventory': 'npm pack inventory does not match the staged archive',
                         'mismatched pack inventory': 'npm pack inventory does not match the staged archive',
                         'duplicate pack inventory': 'npm pack inventory contains an invalid or repeated file',
                         'same-size stale runtime inventory': 'npm pack inventory does not cover the archived CLI runtime files',
                         'stale UTF-8 runtime file': 'installed CLI entry differs from the staged archive: ' + utf8Runtime,
                         'stale UTF-8 runtime with caller tar quoting': 'installed CLI entry differs from the staged archive: ' + utf8Runtime };
        assert.notEqual(run.status, 0);
        assert.equal(run.stdout, '');
        assert.ok(run.stderr.includes(reason[fault]), run.stderr);
      }
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });
}

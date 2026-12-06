#!/usr/bin/env node
// Verify the disposable offline installation before launching the bin.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { accessSync, constants, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';

const [prefix, archive, rawPackReceipt] = process.argv.slice(2);
const pack = JSON.parse(rawPackReceipt);
const installedRoot = join(realpathSync(prefix), 'node_modules', '@neuradesk', 'cli');
if (realpathSync(installedRoot) !== installedRoot) {
  throw Error('unexpected installed CLI package path');
}
const manifest = JSON.parse(readFileSync(join(installedRoot, 'package.json'), 'utf8'));
if (pack.name !== '@neuradesk/cli' || typeof pack.version !== 'string' || !pack.version ||
    manifest.name !== pack.name || manifest.version !== pack.version ||
    !['bin/neura.js', './bin/neura.js'].includes(manifest.bin?.neura)) {
  throw Error('installed CLI manifest identity does not match the packed CLI');
}
const expected = join(installedRoot, 'bin', 'neura.js');
const binPath = join(prefix, 'node_modules', '.bin', 'neura');
let launcher;
try {
  launcher = realpathSync(binPath);
} catch (error) {
  if (error?.code !== 'ENOENT') throw error;
  throw Error('installed neura launcher is missing or has a broken link', { cause: error });
}
if (launcher !== expected) {
  throw Error('installed neura launcher does not resolve to the packed CLI entry');
}
const digest = createHash('sha256').update(readFileSync(archive)).digest('hex');
if (digest !== pack.digest) {
  throw Error('staged CLI archive does not match the pack receipt');
}
// Bind the package-local compiler paths and the environment bootstrap used by Bun.
for (const entry of ['package.json', 'bin/neura.js', 'tsconfig.json', 'src/cli.ts',
                      'src/load-env.ts', 'src/lib/neura-cli/load-cli-env.ts']) {
  const packedBytes = execFileSync('tar', ['-xOf', archive, 'package/' + entry]);
  const installedPath = join(installedRoot, entry);
  if (realpathSync(installedPath) !== installedPath ||
      !packedBytes.equals(readFileSync(installedPath))) {
    throw Error('installed CLI entry differs from the staged archive: ' + entry);
  }
}
try {
  accessSync(launcher, constants.X_OK);
} catch (error) {
  throw Error('installed neura launcher is not executable', { cause: error });
}
// npm's POSIX bin link needs the interpreter line in addition to execute access.
const interpreter = Buffer.from('#!/usr/bin/env node\n');
if (!readFileSync(launcher).subarray(0, interpreter.length).equals(interpreter)) {
  throw Error('installed neura launcher is missing its Node interpreter line');
}
console.log(JSON.stringify({ name: manifest.name, version: manifest.version, digest }));

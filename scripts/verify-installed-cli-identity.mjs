#!/usr/bin/env node
// Verify the disposable offline installation before launching the bin.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { accessSync, constants, lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';

const [prefix, archive, rawPackReceipt, inventoryPath] = process.argv.slice(2);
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
const archiveBytes = readFileSync(archive);
const digest = createHash('sha256').update(archiveBytes).digest('hex');
if (digest !== pack.digest) {
  throw Error('staged CLI archive does not match the pack receipt');
}

let inventory;
try {
  inventory = JSON.parse(readFileSync(inventoryPath, 'utf8'));
} catch (error) {
  throw Error('npm pack inventory is unavailable', { cause: error });
}
const packed = Array.isArray(inventory) && inventory.length === 1 ? inventory[0] : null;
const integrity = 'sha512-' + createHash('sha512').update(archiveBytes).digest('base64');
if (packed?.name !== pack.name || packed.version !== pack.version ||
    packed.integrity !== integrity || packed.size !== archiveBytes.length ||
    !Array.isArray(packed.files) || packed.files.length !== pack.files) {
  throw Error('npm pack inventory does not match the staged archive');
}

const entries = new Set();
for (const row of packed.files) {
  const entry = row?.path;
  if (typeof entry !== 'string' || entry.includes('\\') || /[\u0000-\u001f\u007f]/.test(entry) ||
      entry.split('/').some(part => !part || part === '.' || part === '..') || entries.has(entry)) {
    throw Error('npm pack inventory contains an invalid or repeated file');
  }
  entries.add(entry);
}

const required = ['package.json', 'bin/neura.js', 'tsconfig.json', 'src/cli.ts',
                  'src/load-env.ts', 'src/lib/neura-cli/load-cli-env.ts'];
for (const entry of required) {
  if (!entries.has(entry)) throw Error('npm pack inventory is missing a required CLI entry: ' + entry);
}

// Verify the inventory's runtime subset against the tar index before
// comparing bytes, so a counted but omitted runtime member cannot be missed.
const isRuntime = path => path === 'package.json' || path === 'tsconfig.json' || /^(bin|src)\//.test(path);
const runtimeEntries = [...entries].filter(isRuntime);
// Read the archive with the verifier's own options, not a caller's tar
// display preferences. On Linux use UTF-8 even under an ASCII caller locale,
// while keeping tar's normal escaping for control characters.
const tarEnv = { ...process.env };
delete tarEnv.TAR_OPTIONS;
if (process.platform === 'linux') tarEnv.LC_ALL = 'C.UTF-8';
const archivedRuntime = execFileSync('tar', ['-tf', archive], { encoding: 'utf8', env: tarEnv })
  .split('\n')
  .filter(member => member.startsWith('package/') && !member.endsWith('/'))
  .map(member => member.slice('package/'.length))
  .filter(isRuntime);
if (archivedRuntime.length !== runtimeEntries.length ||
    new Set(archivedRuntime).size !== archivedRuntime.length ||
    archivedRuntime.some(entry => !entries.has(entry))) {
  throw Error('npm pack inventory does not cover the archived CLI runtime files');
}

// Bind the dispatcher imports, not merely the files reached by the smoke command.
for (const entry of runtimeEntries) {
  const packedBytes = execFileSync('tar', ['-xOf', archive, 'package/' + entry], { env: tarEnv });
  const installedPath = join(installedRoot, entry);
  try {
    if (lstatSync(installedPath).isFile() && realpathSync(installedPath) === installedPath &&
        packedBytes.equals(readFileSync(installedPath))) continue;
  } catch (error) {
    throw Error('installed CLI entry differs from the staged archive: ' + entry, { cause: error });
  }
  throw Error('installed CLI entry differs from the staged archive: ' + entry);
}
// The packed files matching is not enough if an older installation also
// left a runtime file under bin/ or src/. Walk those two directories only;
// docs, empty directories, and dependency packages remain out of scope.
const pendingDirectories = ['bin', 'src'];
while (pendingDirectories.length) {
  const directory = pendingDirectories.pop();
  for (const child of readdirSync(join(installedRoot, directory), { withFileTypes: true })) {
    const entry = directory + '/' + child.name;
    if (child.isDirectory()) pendingDirectories.push(entry);
    else if (!entries.has(entry)) {
      throw Error('installed CLI has an extra runtime entry not in the staged archive: ' + entry);
    }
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

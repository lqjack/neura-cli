import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { copyFile, mkdir, readFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const [repo, destination, ...archives] = process.argv.slice(2);
const readJson = async name => JSON.parse(await readFile(join(repo, name), 'utf8'));
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

async function readBunLock() {
  try {
    // Explicitly use Bun's data-only JSONC loader. The lock permits comments
    // and trailing commas; the path is never interpreted as JavaScript.
    const { default: lock } = await import(pathToFileURL(resolve(repo, 'bun.lock')).href, { with: { type: 'jsonc' } });
    if (
      lock?.lockfileVersion !== 1 ||
      !isRecord(lock.workspaces) ||
      Object.keys(lock.workspaces).length !== 1 ||
      !isRecord(lock.workspaces['']?.dependencies) ||
      !isRecord(lock.packages)
    ) {
      throw Error('Unsupported lock shape');
    }
    return lock;
  } catch {
    throw Error('Cannot read supported Bun JSONC lockfile');
  }
}

try {
  const { dependencies } = await readJson('package.json');
  const { packages } = await readJson('package-lock.json');
  const names = Object.keys(dependencies).sort();
  const expected = new Map();
  if (!names.length || archives.length !== names.length) {
    throw Error('Provide one locally verified tarball per direct dependency');
  }
  const npmDependencies = packages?.['']?.dependencies;
  if (!isRecord(npmDependencies) || Object.keys(npmDependencies).some(name => !Object.hasOwn(dependencies, name))) {
    throw Error('npm lock declares unexpected direct dependencies');
  }
  const bunLock = await readBunLock();
  const bunDependencies = bunLock.workspaces[''].dependencies;
  if (Object.keys(bunDependencies).some(name => !Object.hasOwn(dependencies, name))) {
    throw Error('Bun lock declares unexpected direct dependencies');
  }
  for (const name of names) {
    const npmEntry = packages[`node_modules/${name}`];
    const locked = npmEntry?.integrity;
    if (
      !Object.hasOwn(npmDependencies, name) ||
      dependencies[name] !== npmDependencies[name] ||
      !/^sha512-[A-Za-z0-9+/]{86}==$/.test(locked ?? '') ||
      expected.has(locked)
    ) {
      throw Error(`Missing or inconsistent SHA-512 lock pin for ${name}`);
    }
    const bunEntry = bunLock.packages[name];
    if (
      !Object.hasOwn(bunDependencies, name) ||
      dependencies[name] !== bunDependencies[name] ||
      typeof npmEntry.version !== 'string' ||
      !npmEntry.version ||
      !Array.isArray(bunEntry) ||
      bunEntry.length !== 4 ||
      bunEntry[0] !== `${name}@${npmEntry.version}` ||
      bunEntry[3] !== locked
    ) {
      throw Error(`Bun lock disagrees with npm lock for ${name}`);
    }
    expected.set(locked, name);
  }

  // Check the exact private copies that npm will consume, not the caller paths.
  await mkdir(destination, { mode: 0o700 });
  const seen = new Set();
  for (const [index, archive] of archives.entries()) {
    const staged = join(destination, `dependency-${index}.tgz`);
    await copyFile(archive, staged);
    const hash = createHash('sha512');
    for await (const chunk of createReadStream(staged)) hash.update(chunk);
    const name = expected.get(`sha512-${hash.digest('base64')}`);
    if (!name || seen.has(name)) {
      throw Error(`Dependency archive ${index + 1} does not match a remaining SHA-512 lock pin`);
    }
    seen.add(name);
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 2;
}

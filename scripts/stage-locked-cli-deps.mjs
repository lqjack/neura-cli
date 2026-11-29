import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { copyFile, mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

const [repo, destination, ...archives] = process.argv.slice(2);
const readJson = async name => JSON.parse(await readFile(join(repo, name), 'utf8'));

try {
  const { dependencies } = await readJson('package.json');
  const { packages } = await readJson('package-lock.json');
  const names = Object.keys(dependencies).sort();
  const expected = new Map();
  if (!names.length || archives.length !== names.length) {
    throw Error('Provide one locally verified tarball per direct dependency');
  }
  for (const name of names) {
    const locked = packages[`node_modules/${name}`]?.integrity;
    if (
      dependencies[name] !== packages['']?.dependencies?.[name] ||
      !/^sha512-[A-Za-z0-9+/]{86}==$/.test(locked ?? '') ||
      expected.has(locked)
    ) {
      throw Error(`Missing or inconsistent SHA-512 lock pin for ${name}`);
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

// Opt-in characterization of the existing installed CLI, not a native speed test.
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

test('installed connector list keeps empty and populated local catalog output distinct', () => {
  const input = process.env.NEURA_TEST_INSTALLED_BIN;
  const bun = process.env.NEURA_TEST_BUN;
  assert(path.isAbsolute(input ?? '') && path.isAbsolute(bun ?? ''),
    'provide absolute NEURA_TEST_INSTALLED_BIN and NEURA_TEST_BUN paths');
  assert.equal(path.basename(input), 'neura');
  assert.equal(path.basename(path.dirname(input)), '.bin');
  assert.equal(path.basename(bun), 'bun');
  fs.accessSync(bun, fs.constants.X_OK);
  const pkg = path.join(path.dirname(path.dirname(input)), '@neuradesk', 'cli');
  assert.equal(fs.realpathSync(input), fs.realpathSync(path.join(pkg, 'bin', 'neura.js')));
  const installed = JSON.parse(fs.readFileSync(path.join(pkg, 'package.json'), 'utf8'));
  const source = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../package.json'), 'utf8'));
  assert.equal(source.name, '@neuradesk/cli');
  assert.equal(installed.name, source.name);
  assert.equal(installed.version, source.version, 'install the package version from this checkout');

  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'neura-connector-list-'));
  try {
    const cwd = path.join(scratch, 'cwd');
    const home = path.join(scratch, 'home');
    const bin = path.join(scratch, 'bin');
    for (const dir of [cwd, home, bin]) fs.mkdirSync(dir);
    fs.symlinkSync(fs.realpathSync(process.execPath), path.join(bin, 'node'));
    fs.symlinkSync(fs.realpathSync(bun), path.join(bin, 'bun'));
    const run = (args, stdout, stderr) => {
      const result = spawnSync(input, ['connector', 'list', ...args], {
        cwd, timeout: 5000, env: {
          HOME: home, TMPDIR: scratch, LC_ALL: 'C',
          PATH: bin,
        },
      });
      assert.ifError(result.error);
      assert.equal(result.signal, null);
      assert.equal(result.status, 0);
      assert.deepEqual(result.stdout, Buffer.from(stdout), 'stdout bytes');
      assert.deepEqual(result.stderr, Buffer.from(stderr), 'stderr bytes');
    };

    const plugin = 'software-evol-os-plugin';
    const banner = `[connector] catalog (${plugin}) — assets/connectors/connectors.yaml\n`;
    const reference = '[connector] reference: https://github.com/anthropics/knowledge-work-plugins\n';
    run([], '', banner + `  (no assets/connectors/connectors.yaml for ${plugin})\n` + reference);
    run(['--json'], 'null\n', '');

    const catalog = path.join(home, '.neura', 'plugins', plugin, 'assets', 'connectors');
    fs.mkdirSync(catalog, { recursive: true });
    fs.writeFileSync(path.join(catalog, 'connectors.yaml'), [
      'version: 2', 'reference: local-fixture', 'connectors:',
      '  - id: demo', '    label: Test', '    description: synthetic catalog only',
      '    required: " TRUE "', '    required_env: [SAMPLE]', '',
    ].join('\n'));
    run([], '', banner + '  - demo: synthetic catalog only\n' + reference);
    run(['--json'], JSON.stringify({
      version: '2',
      reference: 'local-fixture',
      connectors: [{
        id: 'demo', label: 'Test', description: 'synthetic catalog only',
        required: true, requiredEnv: ['SAMPLE'], envSource: 'optional',
      }],
    }, null, 2) + '\n', '');
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
});

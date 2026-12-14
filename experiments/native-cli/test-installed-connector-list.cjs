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
    const invoke = (args, overrides = {}) => {
      const result = spawnSync(input, ['connector', 'list', ...args], {
        cwd, timeout: 5000, env: {
          HOME: home, TMPDIR: scratch, LC_ALL: 'C',
          PATH: bin, ...overrides,
        },
      });
      assert.ifError(result.error);
      assert.equal(result.signal, null);
      return result;
    };
    const run = (args, stdout, stderr, overrides) => {
      const result = invoke(args, overrides);
      assert.equal(result.status, 0);
      assert.deepEqual(result.stdout, Buffer.from(stdout), 'stdout bytes');
      assert.deepEqual(result.stderr, Buffer.from(stderr), 'stderr bytes');
    };

    const plugin = 'software-evol-os-plugin';
    const banner = `[connector] catalog (${plugin}) — assets/connectors/connectors.yaml\n`;
    const reference = '[connector] reference: https://github.com/anthropics/knowledge-work-plugins\n';
    run([], '', banner + `  (no assets/connectors/connectors.yaml for ${plugin})\n` + reference);
    run(['--json'], 'null\n', '');

    const catalog = (root, reference) => {
      const dir = path.join(root, plugin, 'assets', 'connectors');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'connectors.yaml'), [
        'version: 2', 'reference: ' + reference, 'connectors:',
        '  - id: demo', '    label: Test', '    description: synthetic catalog only',
        '    required: " TRUE "', '    required_env: [SAMPLE]', '',
      ].join('\n'));
    };
    const json = reference => JSON.stringify({
      version: '2',
      reference,
      connectors: [{
        id: 'demo', label: 'Test', description: 'synthetic catalog only',
        required: true, requiredEnv: ['SAMPLE'], envSource: 'optional',
      }],
    }, null, 2) + '\n';

    catalog(path.join(home, '.neura', 'plugins'), 'local-fixture');
    run([], '', banner + '  - demo: synthetic catalog only\n' + reference);
    run(['--json'], json('local-fixture'), '');

    // Give each simultaneous location a distinct source marker. This catches
    // either override being ignored or an explicit empty root falling back.
    const neuraHome = path.join(scratch, 'alternate home');
    const bundleRoot = path.join(scratch, 'bundle root');
    const emptyRoot = path.join(scratch, 'empty root');
    fs.mkdirSync(emptyRoot);
    catalog(path.join(neuraHome, 'plugins'), 'alternate-home-fixture');
    catalog(bundleRoot, 'explicit-root-fixture');
    run(['--json'], json('alternate-home-fixture'), '', { NEURA_HOME: neuraHome });
    run(['--json'], json('explicit-root-fixture'), '', {
      NEURA_HOME: neuraHome, NEURA_PLUGIN_BUNDLE_ROOT: bundleRoot,
    });
    run(['--json'], 'null\n', '', {
      NEURA_HOME: neuraHome, NEURA_PLUGIN_BUNDLE_ROOT: emptyRoot,
    });

    // A readable but empty catalog differs from an absent or unusable catalog.
    const fixtureDir = path.join(emptyRoot, plugin, 'assets', 'connectors');
    fs.mkdirSync(fixtureDir, { recursive: true });
    const fixtureFile = path.join(fixtureDir, 'connectors.yaml');
    const env = { NEURA_PLUGIN_BUNDLE_ROOT: emptyRoot };
    const emptyJson = JSON.stringify({ version: '1', reference: '', connectors: [] }, null, 2) + '\n';
    for (const yaml of ['{}\n', 'connectors: []\n', 'connectors: null\n']) {
      fs.writeFileSync(fixtureFile, yaml);
      run(['--json'], emptyJson, '', env);
    }
    fs.writeFileSync(fixtureFile, 'connectors: [demo]\n');
    run(['--json'], 'null\n', '', env);

    fs.writeFileSync(fixtureFile, 'connectors: [\n');
    const malformed = invoke(['--json'], env);
    assert.equal(malformed.status, 1, 'malformed YAML is a command failure');
    assert.equal(malformed.stdout.length, 0, 'failure cannot be catalog data on stdout');
    // The Bun diagnostic wording and source paths are not part of this contract.
    assert.ok(malformed.stderr.toString().trim(), 'failure produces a stderr diagnostic');
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
});

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { test } from 'node:test'

const installed = process.env.NEURA_INSTALLED_BIN
const opts = { skip: !installed && 'set NEURA_INSTALLED_BIN to the offline installed launcher' }

function withCatalog(t, contents) {
  assert(isAbsolute(installed), 'installed launcher path must be absolute')
  assert.match(realpathSync(installed), /[/\\]node_modules[/\\]@neuradesk[/\\]cli[/\\]bin[/\\]neura\.js$/)
  const root = mkdtempSync(join(tmpdir(), 'neura-installed-catalog-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const slug = 'synthetic-connector-test'
  const plugins = join(root, 'plugins')
  const cwd = join(root, 'unrelated-cwd')
  const home = join(root, 'home')
  const assets = join(plugins, slug, 'assets', 'connectors')
  mkdirSync(cwd)
  mkdirSync(home)
  mkdirSync(assets, { recursive: true })
  const update = yaml => writeFileSync(join(assets, 'connectors.yaml'), yaml)
  if (contents !== null) update(contents)
  return {
    slug, update,
    run(json) {
      const result = spawnSync(installed, ['connector', 'list', '--plugin', slug, ...(json ? ['--json'] : [])],
        { cwd, env: { HOME: home, PATH: process.env.PATH, NEURA_PLUGIN_BUNDLE_ROOT: plugins },
          encoding: 'utf8', timeout: 10_000 })
      assert.equal(result.error, undefined)
      assert.equal(result.status, 0, result.stderr)
      return result
    },
  }
}

for (const [name, contents] of [
  ['missing file', null],
  ['malformed YAML', 'connectors: [\n'],
  ['explicit null collection', 'connectors: null\n'],
  ['duplicate projected ID', 'connectors: [{id: 0}, {id: "0"}]\n'],
  ['invalid required flag', 'connectors: [{id: "otherwise valid", required: "maybe"}]\n'],
]) {
  test('offline installed CLI reports an unavailable catalog for ' + name, opts, t => {
    const f = withCatalog(t, contents)
    const json = f.run(true)
    assert.equal(json.stdout, 'null\n')
    assert.equal(json.stderr, '')
    const text = f.run(false)
    assert.equal(text.stdout, '')
    assert(text.stderr.includes('(no assets/connectors/connectors.yaml for ' + f.slug + ')'))
  })
}

test('offline installed CLI reads exact IDs and flags after an invalid file is repaired', opts, t => {
  const f = withCatalog(t, 'connectors: [\n')
  assert.equal(f.run(true).stdout, 'null\n')
  f.update('connectors: [{id: "007", required: "false"}, {id: 7, required: " TRUE "}, {id: 0}]\n')
  const result = f.run(true)
  assert.equal(result.stderr, '')
  const rows = JSON.parse(result.stdout).connectors
  assert.deepEqual(rows.map(({ id, required }) => [id, required]), [['007', false], ['7', true], ['0', false]])
})

test('offline installed CLI neither erases malformed required_env nor stringifies non-string entries', opts, t => {
  const f = withCatalog(t, 'connectors: [{id: sample, required_env: SAMPLE_TOKEN}]\n')
  assert.equal(f.run(true).stdout, 'null\n')
  f.update('connectors: [{id: sample, required_env: [null]}]\n')
  assert.equal(f.run(true).stdout, 'null\n')
  f.update('connectors: [{id: sample, required_env: [SAMPLE_TOKEN]}]\n')
  assert.deepEqual(JSON.parse(f.run(true).stdout).connectors[0].requiredEnv, ['SAMPLE_TOKEN'])
})

test('offline installed CLI rejects ambiguous YAML mapping keys, then reads the repair', opts, t => {
  const f = withCatalog(t, 'connectors: [{id: sample, required: true, required: false}]\n')
  assert.equal(f.run(true).stdout, 'null\n')
  f.update('connectors: [{id: sample, required: true}]\n')
  assert.equal(JSON.parse(f.run(true).stdout).connectors[0].required, true)
})

test('offline installed CLI treats structured metadata as unavailable, then reads the repair', opts, t => {
  const f = withCatalog(t, 'connectors: [{id: sample, label: {name: display}}]\n')
  assert.equal(f.run(true).stdout, 'null\n')
  assert.equal(f.run(false).stdout, '')
  f.update('version: 2\nconnectors: [{id: sample, label: display}]\n')
  const result = JSON.parse(f.run(true).stdout)
  assert.equal(result.version, '2')
  assert.equal(result.connectors[0].label, 'display')
})

test('offline installed CLI separates an unresolved alias from a valid alias', opts, t => {
  const f = withCatalog(t, 'connectors: [{id: sample, label: *display}]\n')
  assert.equal(f.run(true).stdout, 'null\n')
  assert.equal(f.run(false).stdout, '')
  f.update('label: &display valid\nconnectors: [{id: sample, label: *display}]\n')
  assert.equal(JSON.parse(f.run(true).stdout).connectors[0].label, 'valid')
})

test('offline installed CLI rejects malformed UTF-8 then reads valid Unicode', opts, t => {
  const f = withCatalog(t, Buffer.concat([
    Buffer.from('connectors: [{id: demo, label: "'),
    Buffer.from([0xff]),
    Buffer.from('"}]\n'),
  ]))
  const rejected = f.run(true)
  assert.deepEqual(JSON.parse(rejected.stdout), null)
  assert(!rejected.stderr.includes('\uFFFD'))
  f.update('\uFEFFconnectors: [{id: "有效", label: "\uFFFD"}]\n')
  const accepted = JSON.parse(f.run(true).stdout)
  assert.equal(accepted.connectors[0].id, '有效')
  assert.equal(accepted.connectors[0].label, '\uFFFD')
})

test('offline installed CLI refuses a rounded integer ID and retains its quoted repair', opts, t => {
  const f = withCatalog(t, 'connectors: [{id: 9007199254740993}]\n')
  assert.equal(f.run(true).stdout, 'null\n')
  assert.equal(f.run(false).stdout, '')
  f.update('connectors: [{id: "9007199254740993"}]\n')
  assert.equal(JSON.parse(f.run(true).stdout).connectors[0].id, '9007199254740993')
})

test('offline installed CLI preserves identity across decimal, exponent and alias repairs', opts, t => {
  const f = withCatalog(t, 'connectors: [{id: 0.10000000000000001}]\n')
  assert.equal(f.run(true).stdout, 'null\n')
  assert.equal(f.run(false).stdout, '')
  f.update('a: &id 1e-400\nconnectors: [{id: *id}]\n')
  assert.equal(f.run(true).stdout, 'null\n')
  f.update('connectors: [{id: "0.10000000000000001"}, {id: 15e-1}]\n')
  assert.deepEqual(JSON.parse(f.run(true).stdout).connectors.map(({id}) => id), ['0.10000000000000001','1.5'])
})

test('offline installed CLI refuses invisible-only IDs, then reads unchanged visible repairs', opts, t => {
  const f = withCatalog(t, 'connectors: [{id: readable}]\n')
  for (const id of ['\u200b\u2060', '\ufe0f', '\u0301', '\u2800', '\u115f\u3164']) {
    f.update('connectors:\n  - id: readable\n  - id: ' + JSON.stringify(id) + '\n')
    const json = f.run(true)
    assert.equal(json.stdout, 'null\n')
    assert.equal(json.stderr, '')
    const text = f.run(false)
    assert.equal(text.stdout, '')
    assert(text.stderr.includes('(no assets/connectors/connectors.yaml for ' + f.slug + ')'))
  }
  const ids = ['连接器', 'a\u0301', '🧑\u200d🔬', '\u2800⠁', '007']
  f.update('connectors:\n' + ids.map(id => '  - id: ' + JSON.stringify(id)).join('\n') + '\n')
  assert.deepEqual(JSON.parse(f.run(true).stdout).connectors.map(row => row.id), ids)
})

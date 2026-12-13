import { afterEach, describe, expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import { mkdirSync, mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { loadPluginConnectorCatalog } from "./plugin-repo-workspace"

const previousRoot = process.env.NEURA_PLUGIN_BUNDLE_ROOT
let scratch: string | undefined
afterEach(() => {
  if (scratch) rmSync(scratch, { recursive: true, force: true })
  if (previousRoot === undefined) delete process.env.NEURA_PLUGIN_BUNDLE_ROOT
  else process.env.NEURA_PLUGIN_BUNDLE_ROOT = previousRoot
})

function writeCatalog(yaml: string) {
  scratch = mkdtempSync(join(tmpdir(), "neura-connector-catalog-"))
  const slug = scratch.split(/[\\/]/).at(-1)!
  const dir = join(scratch, slug, "assets", "connectors")
  mkdirSync(dir, { recursive: true })
  process.env.NEURA_PLUGIN_BUNDLE_ROOT = scratch
  writeFileSync(join(dir, "connectors.yaml"), yaml)
  return slug
}

describe("local connector catalog", () => {
  test("does not report optional YAML connectors as required", () => {
    const slug = writeCatalog(`version: 1
connectors:
  - id: explicit
    required: true
  - id: optional
    required: false
  - id: templated-enabled
    required: " TRUE "
  - id: templated-disabled
    required: "false"
  - id: omitted
`)
    expect(loadPluginConnectorCatalog(slug)?.connectors.map(({ id, required }) => [id, required]))
      .toEqual([
        ["explicit", true], ["optional", false], ["templated-enabled", true],
        ["templated-disabled", false], ["omitted", false],
      ])
  })
})

describe("local catalog document shape", () => {
  for (const [label, yaml] of [
    ["zero-byte file", ""],
    ["comments-only file", "# not configured\n"],
    ["scalar", "unused placeholder\n"],
    ["sequence", "- unused placeholder\n"],
  ]) {
    test(`does not treat ${label} as a readable catalog`, () => {
      expect(loadPluginConnectorCatalog(writeCatalog(yaml))).toBeNull()
    })
  }

  test("preserves a readable explicitly empty catalog", () => {
    const catalog = loadPluginConnectorCatalog(writeCatalog("version: 7\nconnectors: []\n"))
    expect(catalog).toEqual({ version: "7", reference: "", connectors: [] })
  })
})

describe("local catalog entries", () => {
  for (const [label, yaml] of [
    ["scalar collection", "connectors: placeholder\n"],
    ["mapping collection", "connectors: {first: fixture}\n"],
    ["mixed null row", "connectors:\n  - id: retained\n  - null\n"],
    ["scalar row", "connectors: [placeholder]\n"],
    ["nested sequence row", "connectors: [[placeholder]]\n"],
  ]) {
    test(`does not report ${label} as a readable catalog`, () => {
      expect(loadPluginConnectorCatalog(writeCatalog(yaml))).toBeNull()
    })
  }

  test("preserves a legacy mapping without a connector collection", () => {
    const catalog = loadPluginConnectorCatalog(writeCatalog("version: 7\nreference: legacy\n"))
    expect(catalog).toEqual({ version: "7", reference: "legacy", connectors: [] })
  })
})

describe("catalog row identity", () => {
  for (const [label, row] of [
    ["omitted ID", "  - label: stub"],
    ["null ID", "  - id:"],
    ["blank ID", '  - id: "  "'],
    ["mapping ID", "  - id: {name: stub}"],
    ["boolean ID", "  - id: false"],
  ]) {
    test(`does not treat a catalog with a ${label} as readable`, () => {
      const catalog = loadPluginConnectorCatalog(writeCatalog(`connectors:\n  - id: retained\n${row}\n`))
      expect(catalog).toBeNull()
    })
  }

  test("preserves exact string and legacy finite numeric IDs", () => {
    const catalog = loadPluginConnectorCatalog(writeCatalog('connectors: [{id: "007"}, {id: 0}]\n'))
    expect(catalog?.connectors.map(({ id, label }) => [id, label])).toEqual([["007", "007"], ["0", "0"]])
  })
})


test("an incomplete local catalog is unavailable in JSON and text without caching the error", () => {
  const slug = writeCatalog("connectors: [\n")
  const entry = fileURLToPath(new URL("../../cli.ts", import.meta.url))
  const json = spawnSync(process.execPath, [entry, "connector", "list", "--plugin", slug, "--json"],
    { encoding: "utf8", timeout: 10_000 })
  expect(json.error).toBeUndefined()
  expect(json.status).toBe(0)
  expect(json.stdout).toBe("null\n")

  const text = spawnSync(process.execPath, [entry, "connector", "list", "--plugin", slug],
    { encoding: "utf8", timeout: 10_000 })
  expect(text.error).toBeUndefined()
  expect(text.status).toBe(0)
  expect(text.stderr).toContain(`(no assets/connectors/connectors.yaml for ${slug})`)

  expect(loadPluginConnectorCatalog(slug)).toBeNull()
  writeFileSync(join(scratch!, slug, "assets", "connectors", "connectors.yaml"),
    'connectors: [{id: "recovered", required: "false"}]\n')
  expect(loadPluginConnectorCatalog(slug)?.connectors.map(({ id, required }) => [id, required]))
    .toEqual([["recovered", false]])
})

describe("projected connector IDs", () => {
  for (const [label, rows] of [
    ["repeated literal ID", '{id: shared, required: false}, {id: shared, required: true}'],
    ["numeric and string ID collision", '{id: 0, required: false}, {id: "0", required: true}'],
  ]) {
    test(`rejects a ${label} without caching the catalog`, () => {
      const slug = writeCatalog(`connectors: [${rows}]\n`)
      expect(loadPluginConnectorCatalog(slug)).toBeNull()

      writeFileSync(join(scratch!, slug, "assets", "connectors", "connectors.yaml"),
        'connectors: [{id: "007"}, {id: 7}]\n')
      expect(loadPluginConnectorCatalog(slug)?.connectors.map(({ id }) => id))
        .toEqual(["007", "7"])
    })
  }
})

describe("explicit null connector collections", () => {
  for (const [label, value] of [["blank value", ""], ["null", " null"], ["tilde", " ~"]]) {
    test(`rejects ${label} without caching an empty catalog`, () => {
      const slug = writeCatalog(`version: 7\nconnectors:${value}\n`)
      expect(loadPluginConnectorCatalog(slug)).toBeNull()

      writeFileSync(join(scratch!, slug, "assets", "connectors", "connectors.yaml"),
        'connectors: [{id: "recovered", required: true}]\n')
      expect(loadPluginConnectorCatalog(slug)?.connectors.map(({ id, required }) => [id, required]))
        .toEqual([["recovered", true]])
    })
  }
})

describe("explicit required flags", () => {
  for (const value of ['"treu"', '""', '" "', '"automatic"', "null", "1", "{enabled: true}", "[]"]) {
    test(`rejects invalid required flag ${value} without caching it`, () => {
      const slug = writeCatalog(`connectors: [{id: stable}, {id: demo, required: ${value}}]\n`)
      expect(loadPluginConnectorCatalog(slug)).toBeNull()
      writeFileSync(join(scratch!, slug, "assets", "connectors", "connectors.yaml"),
        'connectors: [{id: stable}, {id: demo, required: " TrUE "}]\n')
      expect(loadPluginConnectorCatalog(slug)?.connectors.map(({ id, required }) => [id, required]))
        .toEqual([["stable", false], ["demo", true]])
    })
  }
})

describe("successful catalog lookups are not snapshots for future calls", () => {
  function currentFile(slug: string) {
    return join(scratch!, slug, "assets", "connectors", "connectors.yaml")
  }

  test("a same-length edit and the original timestamps still expose the new catalog", () => {
    const slug = writeCatalog("connectors: [{id: alpha}]\n")
    expect(loadPluginConnectorCatalog(slug)?.connectors[0].id).toBe("alpha")
    const file = currentFile(slug)
    const { atime, mtime } = statSync(file)
    writeFileSync(file, "connectors: [{id: bravo}]\n")
    utimesSync(file, atime, mtime)
    expect(loadPluginConnectorCatalog(slug)?.connectors[0].id).toBe("bravo")
  })

  test("current invalid content stays unavailable after a successful read", () => {
    const slug = writeCatalog("connectors: [{id: alpha}]\n")
    expect(loadPluginConnectorCatalog(slug)?.connectors[0].id).toBe("alpha")
    writeFileSync(currentFile(slug), "connectors: [\n")
    expect(loadPluginConnectorCatalog(slug)).toBeNull()
  })

  test("removal does not retain a prior connector list", () => {
    const slug = writeCatalog("connectors: [{id: alpha}]\n")
    expect(loadPluginConnectorCatalog(slug)?.connectors[0].id).toBe("alpha")
    rmSync(currentFile(slug))
    expect(loadPluginConnectorCatalog(slug)).toBeNull()
  })

  test("the same slug follows the currently selected bundle root", () => {
    const slug = writeCatalog("connectors: [{id: alpha}]\n")
    expect(loadPluginConnectorCatalog(slug)?.connectors[0].id).toBe("alpha")
    const otherRoot = join(scratch!, "alternate")
    const other = join(otherRoot, slug, "assets", "connectors")
    mkdirSync(other, { recursive: true })
    writeFileSync(join(other, "connectors.yaml"), "connectors: [{id: bravo}]\n")
    process.env.NEURA_PLUGIN_BUNDLE_ROOT = otherRoot
    expect(loadPluginConnectorCatalog(slug)?.connectors[0].id).toBe("bravo")
    process.env.NEURA_PLUGIN_BUNDLE_ROOT = scratch
    expect(loadPluginConnectorCatalog(slug)?.connectors[0].id).toBe("alpha")
  })
})

describe("connector environment requirements", () => {
  for (const requirement of ["null", "SAMPLE_TOKEN", "{name: SAMPLE_TOKEN}", "[42]", "[null]", '[" "]', '[" SAMPLE_TOKEN "]']) {
    test(`rejects a malformed required_env: ${requirement}`, () => {
      const slug = writeCatalog(`connectors: [{id: fixture, required: true, required_env: ${requirement}}]\n`)
      expect(loadPluginConnectorCatalog(slug)).toBeNull()
    })
  }

  test("preserves omitted, explicitly empty and named environment requirements", () => {
    const slug = writeCatalog(`connectors:
  - id: omitted
  - id: empty
    required_env: []
  - id: named
    required_env: [SAMPLE_TOKEN, OTHER_VALUE]
`)
    expect(loadPluginConnectorCatalog(slug)?.connectors.map(({ requiredEnv }) => requiredEnv))
      .toEqual([[], [], ["SAMPLE_TOKEN", "OTHER_VALUE"]])
  })
})

describe("connector catalog YAML mapping keys", () => {
  for (const [label, yaml] of [
    ["collection redirection", "connectors: [{id: first}]\nconnectors: [{id: second}]\n"],
    ["duplicate row fields", "connectors: [{id: fixture, required: true, required: false}]\n"],
    ["quoted equivalent key", 'connectors: [{id: fixture, "id": replacement}]\n'],
    ["environment declaration conflict", "connectors: [{id: fixture, required_env: [FIRST], required_env: [SECOND]}]\n"],
  ]) {
    test(`does not choose a value for ${label}`, () => {
      expect(loadPluginConnectorCatalog(writeCatalog(yaml))).toBeNull()
    })
  }

  test("keeps repeated keys across distinct YAML mappings", () => {
    const slug = writeCatalog("connectors: [{id: first, required: true}, {id: second, required: false}]\n")
    expect(loadPluginConnectorCatalog(slug)?.connectors.map(({ id, required }) => [id, required]))
      .toEqual([["first", true], ["second", false]])
  })
})

describe("connector catalog metadata scalars", () => {
  for (const yaml of [
    "version: {major: 1}\nconnectors: [{id: sample}]\n",
    "reference: [alpha, beta]\nconnectors: [{id: sample}]\n",
    "connectors: [{id: sample, label: {name: alpha}}]\n",
    "connectors: [{id: sample, description: [alpha, beta]}]\n",
    "connectors: [{id: sample, mcp_server: {name: alpha}}]\n",
    "connectors: [{id: sample, env_source: .inf}]\n",
  ]) {
    test(`rejects nonscalar or nonfinite metadata: ${yaml.trim()}`, () => {
      expect(loadPluginConnectorCatalog(writeCatalog(yaml))).toBeNull()
    })
  }

  test("preserves existing scalar conversions and null defaults", () => {
    const slug = writeCatalog(
      "version: 2\nreference: false\n" +
      "connectors: [{id: sample, label: null, description: true, mcp_server: null, env_source: 0}]\n"
    )
    const catalog = loadPluginConnectorCatalog(slug)
    expect(catalog?.version).toBe("2")
    expect(catalog?.reference).toBe("false")
    expect(catalog?.connectors[0]).toMatchObject({
      label: "sample", description: "true", mcpServer: undefined, envSource: "0",
    })
  })
})

describe("connector catalog alias references", () => {
  for (const [label, yaml] of [
    ["missing anchor", "connectors: [{id: sample, label: *display}]\n"],
    ["anchor defined later", "connectors: [{id: sample, label: *display}]\nlabel: &display valid\n"],
  ]) {
    test(`treats a ${label} as unavailable and retries the corrected file`, () => {
      const slug = writeCatalog(yaml)
      expect(loadPluginConnectorCatalog(slug)).toBeNull()
      writeFileSync(join(scratch!, slug, "assets", "connectors", "connectors.yaml"),
        "label: &display valid\nconnectors: [{id: sample, label: *display}]\n")
      expect(loadPluginConnectorCatalog(slug)?.connectors[0].label).toBe("valid")
    })
  }

  test("does not change valid aliases or quoted values beginning with an asterisk", () => {
    const slug = writeCatalog('labels: {one: &one aliased}\nconnectors: [{id: "*not-alias", label: *one}]\n')
    expect(loadPluginConnectorCatalog(slug)?.connectors.map(({ id, label }) => [id, label]))
      .toEqual([["*not-alias", "aliased"]])
  })
})

test("rejects malformed UTF-8 instead of silently replacing catalog text", () => {
  const slug = writeCatalog("connectors: [{id: retained}]\n")
  const file = join(scratch!, slug, "assets", "connectors", "connectors.yaml")
  const prefix = Buffer.from('connectors: [{id: demo, label: "')
  const suffix = Buffer.from('"}]\n')
  writeFileSync(file, Buffer.concat([prefix, Buffer.from([0xff]), suffix]))
  expect(loadPluginConnectorCatalog(slug)).toBeNull()
  // An explicit Unicode replacement character is valid input, not a decoding error.
  writeFileSync(file, '\uFEFFconnectors: [{id: "有效", label: "\uFFFD"}]\n')
  expect(loadPluginConnectorCatalog(slug)?.connectors[0]).toMatchObject({ id: "有效", label: "\uFFFD" })
})

describe("safe numeric connector identity", () => {
  for (const token of ["9007199254740993", "-9007199254740993", "0x20000000000001"]) {
    test(`does not publish a rounded connector ID for ${token}`, () => {
      const slug = writeCatalog(`connectors: [{id: ${token}}]\n`)
      expect(loadPluginConnectorCatalog(slug)).toBeNull()
    })
  }

  test("retains exact large quoted identifiers, legacy decimals and safe integer boundaries", () => {
    const slug = writeCatalog('connectors: [{id: 9007199254740991}, {id: -9007199254740991}, {id: "9007199254740993"}, {id: 1.25}]\n')
    expect(loadPluginConnectorCatalog(slug)?.connectors.map(({ id }) => id))
      .toEqual(["9007199254740991", "-9007199254740991", "9007199254740993", "1.25"])
  })
})

describe("exact decimal connector identity", () => {
  for (const [name, yaml] of [
    ["large decimal", "connectors: [{id: 9007199254740991.4}]"],
    ["tiny exponent", "connectors: [{id: 1e-400}]"],
    ["rounded fraction", "connectors: [{id: 0.10000000000000001}]"],
    ["explicit float tag", "connectors: [{id: !!float 1.00000000000000001e0}]"],
    ["scalar/row/sequence aliases", "a: &id 1e-400\nr: &row {id: *id}\nx: &rows [*row]\nconnectors: *rows"],
    ["YAML 1.1 merge", "%YAML 1.1\n---\nx: &row {id: 0.10000000000000001}\nconnectors: [{<<: *row}]"],
    ["YAML 1.1 sexagesimal", "%YAML 1.1\n---\nconnectors: [{id: 1:00.00000000000000001}]"],
  ]) {
    test(`withholds a rounded connector identity: ${name}`, () => {
      expect(loadPluginConnectorCatalog(writeCatalog(yaml + "\n"))).toBeNull()
    })
  }

  for (const [name, yaml, expected] of [
    ["quoted repair", 'connectors: [{id: "0.10000000000000001"}]', "0.10000000000000001"],
    ["equivalent decimal", "connectors: [{id: 1.50}]", "1.5"],
    ["equivalent exponent", "connectors: [{id: 15e-1}]", "1.5"],
    ["zero exponent", "connectors: [{id: 0e-400}]", "0"],
    ["safe hex", "connectors: [{id: 0x2e}]","46"],
    ["safe YAML 1.1 octal", "%YAML 1.1\n---\nconnectors: [{id: 010}]", "8"],
    ["safe YAML 1.1 sexagesimal", "%YAML 1.1\n---\nconnectors: [{id: 1:00.5}]", "60.5"],
    ["rounded metadata is not an ID", "connectors: [{id: 7, label: 0.10000000000000001}]", "7"],
    ["unrelated marked scalar", "a: 1e-400\nx: &id 1.5\nconnectors: [{id: *id}]", "1.5"],
    ["merge with valid overriding id", "%YAML 1.1\n---\nx: &row {id: 0.10000000000000001}\nconnectors: [{<<: *row, id: 7}]", "7"],
  ]) {
    test(`keeps ${name}`, () => {
      expect(loadPluginConnectorCatalog(writeCatalog(yaml + "\n"))?.connectors[0].id).toBe(expected)
    })
  }
})

describe("connector IDs require a visible character without normalization", () => {
  for (const [name, value] of [
    ["zero-width format", "\u200b\u2060"],
    ["variation selectors alone", "\ufe0f"],
    ["combining marks alone", "\u0301\u20dd"],
    ["blank Braille", "\u2800"],
    ["Hangul fillers", "\u115f\u3164"],
    ["control character", "\u0000"],
  ]) {
    test(`rejects ${name} as a whole connector ID instead of reporting an unfindable row`, () => {
      const slug = writeCatalog("connectors:\n  - id: readable\n  - id: " + JSON.stringify(value) + "\n")
      expect(loadPluginConnectorCatalog(slug)).toBeNull()
    })
  }

  test("round-trips visible multilingual, combining, emoji, Braille and quoted IDs", () => {
    const ids = ["连接器", "a\u0301", "🧑\u200d🔬", "\u2800⠁", "007", "A\u200b", "Ａ"]
    const slug = writeCatalog("connectors:\n" + ids.map(id => "  - id: " + JSON.stringify(id)).join("\n") + "\n")
    expect(loadPluginConnectorCatalog(slug)?.connectors.map(c => c.id)).toEqual(ids)
  })
})

import { describe, expect, test } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { runInNewContext } from "node:vm"
import { deliveryRepoConnectionHint, formatConnectorLines } from "./repo-workspace"

const delivery = { id: "github", label: "GitHub", status: "pending", required: true, envSource: "delivery_repo" }
const optional = { id: "slack", label: "Slack", status: "optional", required: false, envSource: "mcp_oauth" }
const hint = "[connector] Check the saved GitHub delivery repository connection. MCP import does not configure it."

// Exercise the actual status branch without loading the CLI's unrelated integrations.
// The canonical and generated standalone entry files have the same branch.
function statusBranch(): string {
  const entry = [
    new URL("../../../scripts/neura-cli.ts", import.meta.url),
    new URL("../../cli-full.ts", import.meta.url),
    new URL("../../cli.ts", import.meta.url),
  ].find(existsSync)
  if (!entry) throw new Error("CLI entry not found")
  const source = readFileSync(entry, "utf8")
  const commandStart = source.indexOf("async function cmdConnector(")
  const commandEnd = source.indexOf("\nasync function cmdRepo(", commandStart)
  if (commandStart < 0 || commandEnd <= commandStart) throw new Error("Connector command not found")
  const command = source.slice(commandStart, commandEnd)
  const start = command.indexOf('  if (sub === "status") {')
  const end = command.indexOf('  if (sub === "import") {', start)
  if (start < 0 || end <= start) throw new Error("Connector status branch not found")
  const branch = command.slice(start, end)
  const readerImports = branch.match(/const \{ fetchCliDeliveryRepo \} = await import\("(?:\.\.\/src\/|@\/)lib\/neura-cli\/repo-client"\)/g)
  if (readerImports?.length !== 1) throw new Error("Expected one delivery repo reader import")
  return branch.replace(readerImports[0]!, "")
}

async function renderStatus(rows: Array<typeof delivery>, json = false) {
  const data = { ok: true, config: null, connectors: rows }
  const receipt = { ok: true, data }
  const requests: unknown[] = []
  const errors: string[] = []
  const output: string[] = []
  await runInNewContext("(async () => {\n" + statusBranch() + "\n})()", {
    sub: "status", serverUrl: "https://read.synthetic.invalid",
    pluginSlug: "software-evol-os-package", repoFlag: "team/repo", json,
    fetchCliDeliveryRepo: async (opts: unknown) => { requests.push(JSON.parse(JSON.stringify(opts))); return receipt },
    formatConnectorLines, deliveryRepoConnectionHint,
    console: { error: (line: string) => errors.push(line), log: (line: string) => output.push(line) },
  })
  expect(requests).toEqual([{
    serverUrl: "https://read.synthetic.invalid", connectors: true,
    pluginSlug: "software-evol-os-package", repo: "team/repo",
  }])
  return { data, errors, output }
}

describe("pending connector advice", () => {
  test("identifies the saved repository connection without proposing an import", () => {
    expect(deliveryRepoConnectionHint([delivery])).toBe(hint)
    expect(deliveryRepoConnectionHint([{ ...delivery, envSource: "mcp_http" }, delivery])).toBe(hint)
  })
  test("does not guess the cause from the connector ID or requirement alone", () => {
    for (const change of [
      { id: "other" }, { status: "connected" }, { status: "unknown" },
      { status: "optional" }, { required: false }, { required: undefined },
      { envSource: undefined }, { envSource: "env_var" }, { envSource: "mcp_http" },
      { envSource: "mcp_oauth" }, { envSource: null },
    ]) expect(deliveryRepoConnectionHint([{ ...delivery, ...change }])).toBeUndefined()
    expect(deliveryRepoConnectionHint([])).toBeUndefined()
  })

  test("status reports the delivery connection and retains other rows and the pending summary", async () => {
    const { errors, output } = await renderStatus([delivery, optional])
    expect(output).toEqual([])
    expect(errors).toEqual([
      "[connector] plugin=software-evol-os-package repo=team/repo",
      "  ○ github (GitHub) — pending [required]",
      "  · slack (Slack) — optional [optional]",
      "[connector] required pending: github",
      hint,
    ])
  })

  test("a pending non-delivery connector has no guessed remediation", async () => {
    const { errors, output } = await renderStatus([{ ...delivery, envSource: "mcp_http" }])
    expect(output).toEqual([])
    expect(errors).toEqual([
      "[connector] plugin=software-evol-os-package repo=team/repo",
      "  ○ github (GitHub) — pending [required]",
      "[connector] required pending: github",
    ])
  })

  test("a connected delivery row retains its ordinary status without advice", async () => {
    const { errors, output } = await renderStatus([{ ...delivery, status: "connected" }])
    expect(output).toEqual([])
    expect(errors).toEqual([
      "[connector] plugin=software-evol-os-package repo=team/repo",
      "  ✓ github (GitHub) — connected [required]",
    ])
  })

  test("JSON retains the receipt and emits no text advice", async () => {
    const { data, errors, output } = await renderStatus([delivery, optional], true)
    expect(errors).toEqual([])
    expect(output).toEqual([JSON.stringify(data, null, 2)])
  })
})

import { describe, expect, test } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { runInNewContext } from "node:vm"
import { deliveryRepoConnectionHint, formatConnectorLines, parseCliRepoSlug } from "./repo-workspace"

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

async function renderStatus(
  rows: Array<typeof delivery>,
  json = false,
  context: { repoFlag?: string; configuredRepo: string | null; configOverride?: Record<string, unknown> | null } = { repoFlag: "team/repo", configuredRepo: null },
) {
  const { repoFlag, configuredRepo } = context
  const [owner, repo] = configuredRepo?.split("/") ?? []
  const config = context.configOverride === undefined
    ? configuredRepo ? { slug: configuredRepo, owner, repo } : null
    : context.configOverride
  const data = { ok: true, config, connectors: rows }
  const receipt = { ok: true, data }
  const requests: unknown[] = []
  const errors: string[] = []
  const output: string[] = []
  await runInNewContext("(async () => {\n" + statusBranch() + "\n})()", {
    sub: "status", serverUrl: "https://read.synthetic.invalid",
    pluginSlug: "software-evol-os-package", repoFlag, json,
    fetchCliDeliveryRepo: async (opts: unknown) => { requests.push(JSON.parse(JSON.stringify(opts))); return receipt },
    formatConnectorLines, deliveryRepoConnectionHint, parseCliRepoSlug,
    console: { error: (line: string) => errors.push(line), log: (line: string) => output.push(line) },
  })
  expect(requests).toEqual([{
    serverUrl: "https://read.synthetic.invalid", connectors: true,
    pluginSlug: "software-evol-os-package", ...(repoFlag === undefined ? {} : { repo: repoFlag }),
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

  for (const repoFlag of ["team/other", "https://github.com/team/other.git"]) {
    test("status labels requested connector rows separately from the configured repo: " + repoFlag, async () => {
      const { errors, output } = await renderStatus([delivery], false, { repoFlag, configuredRepo: "team/saved" })
      expect(output).toEqual([])
      expect(errors).toEqual([
        "[connector] plugin=software-evol-os-package repo=team/other configuredRepo=team/saved",
        "  ○ github (GitHub) — pending [required]",
        "[connector] required pending: github",
        hint,
      ])
    })
  }

  test("status retains the existing header when repo contexts agree or no explicit repo is requested", async () => {
    for (const repoFlag of ["team/saved", "  ", undefined]) {
      const { errors } = await renderStatus([delivery], false, { repoFlag, configuredRepo: "team/saved" })
      expect(errors[0]).toBe("[connector] plugin=software-evol-os-package repo=team/saved")
    }
  })

  test("JSON retains differing requested and configured repo context without a text header", async () => {
    const { data, errors, output } = await renderStatus([delivery], true, {
      repoFlag: "team/other", configuredRepo: "team/saved",
    })
    expect(errors).toEqual([])
    expect(output).toEqual([JSON.stringify(data, null, 2)])
  })

  test("unsupported requested repo in an unconfirmed text fixture is unavailable, not guessed", async () => {
    const { errors } = await renderStatus([delivery], false, { repoFlag: "unsupported", configuredRepo: "team/saved" })
    expect(errors[0]).toBe("[connector] plugin=software-evol-os-package repo=(unavailable) configuredRepo=team/saved")
  })

  test("inconsistent configured identity is not displayed as a confirmed repo", async () => {
    const { errors } = await renderStatus([delivery], false, {
      repoFlag: "team/other", configuredRepo: null,
      configOverride: { slug: "team/not-saved", owner: "team", repo: "saved" },
    })
    expect(errors[0]).toBe("[connector] plugin=software-evol-os-package repo=team/other configuredRepo=(unavailable)")
  })

  test("without a requested or configured repo, status displays unavailable", async () => {
    const { errors } = await renderStatus([delivery], false, { configuredRepo: null })
    expect(errors[0]).toBe("[connector] plugin=software-evol-os-package repo=(unavailable)")
  })

  test("without a requested repo, contradictory configured identity is unavailable", async () => {
    const { errors } = await renderStatus([delivery], false, {
      configuredRepo: null, configOverride: { slug: "team/not-saved", owner: "team", repo: "saved" },
    })
    expect(errors[0]).toBe("[connector] plugin=software-evol-os-package repo=(unavailable)")
  })
})

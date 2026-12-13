/**
 * CLI standalone slice — connector catalog from local plugin bundles only (no DB).
 * Synced to independent neura-cli repo as plugin-repo-workspace.ts.
 */
import { readFileSync } from "fs"
import path from "path"
import type { ParsedRepository } from "@/lib/delivery/parse-repo-url"
import { getNeuraHomeDir } from "@/lib/plugins/neura-workspace"
import { repoWorkspaceDir } from "@/lib/plugins/neura-workspace"
import { parse as parseYaml, parseDocument, visit, YAMLParseError } from "yaml"

export type PluginConnectorDef = {
  id: string
  label: string
  description: string
  required: boolean
  mcpServer?: string
  requiredEnv: string[]
  envSource: string
}

export type PluginConnectorCatalog = {
  version: string
  reference: string
  connectors: PluginConnectorDef[]
}

/** Root for plugin bundles — set NEURA_PLUGIN_BUNDLE_ROOT to llm-gateway/plugins in dev. */
export function pluginBundleRoot(pluginSlug: string): string {
  const root =
    process.env.NEURA_PLUGIN_BUNDLE_ROOT?.trim() ||
    path.join(getNeuraHomeDir(), "plugins")
  return path.join(root, pluginSlug)
}

export function defaultWorkspacePath(
  _pluginSlug: string | null | undefined,
  owner: string,
  repo: string,
): string {
  return repoWorkspaceDir(owner, repo)
}

function isCatalogMetadataScalar(value: unknown): boolean {
  return value == null || typeof value === "string" || typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value))
}

// YAML distinguishes malformed syntax from unresolved aliases during conversion.
function hasUnresolvedAlias(raw: string): boolean {
  const document = parseDocument(raw, { uniqueKeys: true })
  if (document.errors.length > 0) return false
  const previousAnchors = new Set<string>()
  let unresolved = false
  visit(document, {
    Value(_key, node) {
      if (node.anchor !== undefined) previousAnchors.add(node.anchor)
    },
    Alias(_key, node) {
      if (!previousAnchors.has(node.source)) {
        unresolved = true
        return visit.BREAK
      }
    },
  })
  return unresolved
}

// Preserve decimal identity, not binary floating-point exactness: 1.50 and
// 15e-1 still name the same connector as 1.5. Do not expand exponent notation.
function decimalIdentity(source: string): string | undefined {
  const match = /^([-+]?)([0-9]*)(?:\.([0-9]*))?(?:[eE]([-+]?[0-9]+))?$/.exec(source)
  if (!match || !(match[2] || match[3])) return undefined
  const [, sign, whole, fraction = "", exponent = "0"] = match
  const digits = (whole + fraction).replace(/^0+/, "")
  if (!digits) return "0"
  let end = digits.length
  while (digits[end - 1] === "0") end--
  const significantExponent = exponent.replace(/^[-+]?0*/, "")
  // A source string cannot be long enough to cancel a 13-digit exponent.
  if (significantExponent.length > 12) return "outside-finite-decimal-range"
  const exp = significantExponent ? Number(`${exponent.startsWith("-") ? "-" : ""}${significantExponent}`) : 0
  const power = exp - fraction.length + digits.length - end
  return `${sign === "-" ? "-" : ""}${digits.slice(0, end)}e${power}`
}

function hasRoundedConnectorId(raw: string, rows: Array<Record<string, unknown>>): boolean {
  if (!rows.some(row => typeof row.id === "number")) return false
  const doc = parseDocument(raw, { uniqueKeys: true })
  const lossy = Symbol("lossy numeric connector identity")
  let marked = false
  visit(doc, {
    Scalar(_key, node) {
      if (typeof node.value !== "number" || !Number.isFinite(node.value) || !node.source) return
      // YAML's non-decimal integer forms have already passed the safe integer gate.
      if (node.format === "OCT" || node.format === "HEX" || node.format === "BIN") return
      let source = node.source.replace(/_/g, "")
      if (node.format === "TIME") {
        // YAML 1.1 sexagesimal notation: convert whole units exactly, leaving
        // the final decimal fraction attached after the base-60 fold.
        const negative = source.startsWith("-")
        const [whole, fraction] = source.replace(/^[-+]/, "").split(".")
        const units = whole.split(":").reduce((total, part) => total * 60n + BigInt(part), 0n)
        source = `${negative ? "-" : ""}${units}${fraction === undefined ? "" : `.${fraction}`}`
      }
      const canonical = String(node.value)
      if (source === canonical) return
      const exact = decimalIdentity(source)
      if (exact !== undefined && exact !== decimalIdentity(canonical)) {
        node.value = lossy
        marked = true
      }
    },
  })
  if (!marked) return false
  // Use the parser's own alias and merge conversion again. Only connector IDs
  // are compared; marked legacy numeric metadata keeps its existing rendering.
  const shadow = doc.toJS({ mapAsMap: true }) as unknown
  const projectedRows: unknown = shadow instanceof Map ? shadow.get("connectors") : undefined
  if (!Array.isArray(projectedRows) || projectedRows.length !== rows.length) return true
  return rows.some((row, index) => {
    if (typeof row.id !== "number") return false
    const projected: unknown = projectedRows[index]
    return !(projected instanceof Map) || projected.get("id") !== row.id
  })
}

export function loadPluginConnectorCatalog(pluginSlug: string): PluginConnectorCatalog | null {
  const slug = pluginSlug.trim()
  const file = path.join(pluginBundleRoot(slug), "assets", "connectors", "connectors.yaml")
  // Read the selected bundle on each call. A previously valid catalog says
  // nothing about the current root, contents, or availability.
  let bytes: Buffer
  try {
    bytes = readFileSync(file)
  } catch (error) {
    if (error instanceof Error && (error as NodeJS.ErrnoException).code === "ENOENT") return null
    throw error
  }
  let raw: string
  try {
    // Never give the YAML parser text changed by replacement decoding.
    raw = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch (error) {
    if (error instanceof TypeError) return null
    throw error
  }
  let document: unknown
  try {
    // Use the same single-document, unique-key parser on every runtime.
    // The Bun parser can discard an earlier value before validation sees it.
    document = parseYaml(raw, { uniqueKeys: true })
  } catch (error) {
    if (error instanceof YAMLParseError || (error instanceof ReferenceError && hasUnresolvedAlias(raw))) {
      return null
    }
    throw error
  }
  if (document == null || typeof document !== "object" || Array.isArray(document)) return null
  const parsed = document as Record<string, unknown>
  if (!["version", "reference"].every(key => isCatalogMetadataScalar(parsed[key]))) return null
  const entries: unknown = Object.hasOwn(parsed, "connectors") ? parsed.connectors : []
  if (!Array.isArray(entries) || entries.some((row) => {
    if (row == null || typeof row !== "object" || Array.isArray(row)) return true
    const record = row as Record<string, unknown>
    if (!["label", "description", "mcp_server", "env_source"].every(key =>
      isCatalogMetadataScalar(record[key]))) return true
    const { id, required } = record
    // YAML numbers are already decoded; an unsafe integer may name a different connector.
    // IDs outside the safe integer range must be supplied as quoted text.
    // Require a visible anchor without normalizing the caller's opaque ID.
    const hasReadableId = typeof id === "string" &&
      /(?!(?:\p{Default_Ignorable_Code_Point}|\u2800))[\p{L}\p{N}\p{P}\p{S}]/u.test(id)
    if (!hasReadableId &&
      !(typeof id === "number" && Number.isFinite(id) &&
        (!Number.isInteger(id) || Number.isSafeInteger(id)))) return true
    // Do not erase malformed requirements or turn YAML values into variable names.
    const env = record.required_env
    if (Object.hasOwn(record, "required_env") && (!Array.isArray(env) ||
      env.some(name => typeof name !== "string" || !name || name !== name.trim()))) return true
    // A malformed explicit flag cannot silently make a connector optional.
    return Object.hasOwn(record, "required") && typeof required !== "boolean" &&
      !(typeof required === "string" && /^(true|false)$/i.test(required.trim()))
  })) return null
  const rows = entries as Array<Record<string, unknown>>
  if (hasRoundedConnectorId(raw, rows)) return null
  if (new Set(rows.map(row => String(row.id))).size !== rows.length) return null
  return {
    version: String(parsed.version ?? "1"),
    reference: String(parsed.reference ?? ""),
    connectors: rows.map((c) => ({
      id: String(c.id),
      label: String(c.label ?? c.id),
      description: String(c.description ?? ""),
      required: c.required === true ||
        (typeof c.required === "string" && c.required.trim().toLowerCase() === "true"),
      mcpServer: c.mcp_server ? String(c.mcp_server) : undefined,
      requiredEnv: Array.isArray(c.required_env) ? (c.required_env as string[]) : [],
      envSource: String(c.env_source ?? "optional"),
    })),
  }
}

export function buildConnectorEnvForRepo(
  parsed: ParsedRepository,
  hasToken: boolean,
): Record<string, string> {
  const env: Record<string, string> = {}
  if (parsed.provider === "github") {
    env.GITHUB_REPOSITORY = parsed.slug
    if (hasToken) env.GITHUB_TOKEN = "__configured__"
  }
  return env
}

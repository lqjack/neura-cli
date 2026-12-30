import { deskFetch } from "@/lib/neura-cli/desk-client"

export type CliDeliveryRepoConfig = {
  provider: string
  repoUrl: string
  owner: string
  repo: string
  slug: string
  defaultBranch: string
  clonePath: string | null
  defaultRunnerId: string | null
  hasToken: boolean
}

export type CliDeliveryRepoConnector = {
  id: string
  label: string
  status: string
  required: boolean
}

export type CliDeliveryRepoResponse = {
  ok: boolean
  config: CliDeliveryRepoConfig | null
  connectors?: CliDeliveryRepoConnector[]
  orchestrationPlugin?: string | null
  suggestedWorkspace?: string | null
}

export type FetchCliDeliveryRepoOpts = {
  serverUrl?: string
  /** Include connector status from plugin catalog */
  connectors?: boolean
  /** Plugin bundle for connectors.yaml + default .workspace path */
  pluginSlug?: string
  /** owner/repo — use without saved Desk config (pairs with connectors) */
  repo?: string
}

function deliveryRepoQuery(opts: FetchCliDeliveryRepoOpts): string {
  const q = new URLSearchParams()
  if (opts.connectors) q.set("connectors", "1")
  if (opts.pluginSlug?.trim()) q.set("pluginSlug", opts.pluginSlug.trim())
  if (opts.repo?.trim()) q.set("repo", opts.repo.trim())
  const s = q.toString()
  return s ? `?${s}` : ""
}

function isReadRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function isReadNullableString(value: unknown): value is string | null {
  return value === null || typeof value === "string"
}

function isReadConfig(value: unknown): boolean {
  if (value === null) return true
  if (!isReadRecord(value)) return false
  const strings = ["provider", "repoUrl", "owner", "repo", "slug", "defaultBranch"] as const
  return strings.every((key) => {
    const field = value[key]
    return typeof field === "string" && field.trim().length > 0
  })
    && value.slug === `${value.owner}/${value.repo}`
    && isReadNullableString(value.clonePath)
    && isReadNullableString(value.defaultRunnerId)
    && typeof value.hasToken === "boolean"
}

function isReadConnector(row: unknown): boolean {
  return isReadRecord(row) && ["id", "label", "status"].every(
    (key) => Object.hasOwn(row, key) && typeof row[key] === "string",
  )
}

function confirmsDeliveryRepoRead(data: unknown, withConnectors: boolean, pluginSlug: string | null): boolean {
  if (!isReadRecord(data) || data.ok !== true || Object.hasOwn(data, "error")
      || !Object.hasOwn(data, "config") || !isReadConfig(data.config)) return false
  if (withConnectors || Object.hasOwn(data, "connectors")) {
    if (!Array.isArray(data.connectors) || !data.connectors.every(isReadConnector)) return false
  }
  if ((withConnectors || Object.hasOwn(data, "orchestrationPlugin"))
      && !isReadNullableString(data.orchestrationPlugin)) return false
  if (withConnectors && data.orchestrationPlugin !== pluginSlug) return false
  if ((withConnectors || Object.hasOwn(data, "suggestedWorkspace"))
      && !isReadNullableString(data.suggestedWorkspace)) return false
  return true
}

/** Single GET for delivery repo — pass `connectors: true` instead of a separate fetch. */
export async function fetchCliDeliveryRepo(opts: FetchCliDeliveryRepoOpts = {}) {
  const query = deliveryRepoQuery(opts)
  const params = new URLSearchParams(query)
  const withConnectors = params.get("connectors") === "1"
  const pluginSlug = params.get("pluginSlug")
  let r: Awaited<ReturnType<typeof deskFetch<CliDeliveryRepoResponse>>>
  try {
    r = await deskFetch<CliDeliveryRepoResponse>(`/api/cli/delivery-repo${query}`, {
      serverUrl: opts.serverUrl,
    })
  } catch {
    // The response could not be read; no reliable HTTP status is available here.
    return { ok: false, status: 0, data: null, error: "DELIVERY_REPO_READ_UNCONFIRMED: response could not be read" }
  }
  if (!r.ok && (r.status < 200 || r.status >= 300)) return r
  if (!r.ok || r.status !== 200 || !confirmsDeliveryRepoRead(r.data, withConnectors, pluginSlug)) {
    return { ...r, ok: false, error: "DELIVERY_REPO_READ_UNCONFIRMED: response did not confirm repository state" }
  }
  return r
}

/** Alias: `fetchCliDeliveryRepo({ connectors: true, repo, pluginSlug })` */
export async function fetchCliRepoConnectors(
  opts: Omit<FetchCliDeliveryRepoOpts, "connectors"> = {},
) {
  return fetchCliDeliveryRepo({ ...opts, connectors: true })
}

export async function saveCliDeliveryRepo(
  patch: {
    repo: string
    defaultBranch?: string
    clonePath?: string | null
    defaultRunnerId?: string | null
    repoToken?: string
    pluginSlug?: string
  },
  opts: { serverUrl?: string } = {},
) {
  return deskFetch<{
    ok: boolean
    config: CliDeliveryRepoConfig
    parsed?: { slug: string }
    orchestrationPlugin?: string | null
    suggestedWorkspace?: string | null
  }>("/api/cli/delivery-repo", {
    method: "PUT",
    serverUrl: opts.serverUrl,
    body: JSON.stringify(patch),
  })
}

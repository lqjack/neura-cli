import { describe, expect, test } from "bun:test"
import {
  fetchCliDeliveryRepo,
  fetchCliRepoConnectors,
  type FetchCliDeliveryRepoOpts,
} from "./repo-client"

const base = "https://read.synthetic.invalid"
const config = {
  provider: "github", repoUrl: "https://example.invalid/team/repo.git",
  owner: "team", repo: "repo", slug: "team/repo", defaultBranch: "main",
  clonePath: null, defaultRunnerId: null, hasToken: false,
}
const connectors = [
  { id: "legacy", label: "Legacy", status: "pending", required: null },
  { id: "optional", label: "Optional", status: "unknown", required: false, extra: "raw" },
]
const withConnectors = {
  ok: true, config, connectors, orchestrationPlugin: "plugin-a", suggestedWorkspace: null,
}
const unconfirmed = "DELIVERY_REPO_READ_UNCONFIRMED"

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status })
}

async function readFixture(
  response: () => Response | Promise<Response>,
  opts: FetchCliDeliveryRepoOpts = {},
  alias = false,
) {
  const calls: Array<{ url: string; method: string; body: BodyInit | null | undefined }> = []
  const previous = globalThis.fetch
  globalThis.fetch = (async (url: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(url), method: init?.method ?? "GET", body: init?.body })
    return response()
  }) as typeof fetch
  try {
    const r = alias
      ? await fetchCliRepoConnectors({ ...opts, serverUrl: base })
      : await fetchCliDeliveryRepo({ ...opts, serverUrl: base })
    expect(calls.length).toBe(1)
    expect(calls[0].method).toBe("GET")
    expect(calls[0].body).toBeUndefined()
    return { r, url: calls[0].url }
  } finally {
    globalThis.fetch = previous
  }
}

describe("delivery-repo read receipt", () => {
  for (const [label, data] of [
    ["saved config", { ok: true, config }],
    ["explicit no saved config", { ok: true, config: null }],
    ["nullable and false fields", { ok: true, config: { ...config, clonePath: "", defaultRunnerId: "", hasToken: false } }],
  ] as const) {
    test(`preserves the exact ${label} receipt`, async () => {
      const { r, url } = await readFixture(() => json(data), { repo: " team/repo " })
      expect(r).toEqual({ ok: true, status: 200, data })
      expect(url).toBe(base + "/api/cli/delivery-repo?repo=team%2Frepo")
    })
  }

  test("preserves reported connector rows, metadata and explicit empty list", async () => {
    const opts = { connectors: true, pluginSlug: " plugin-a ", repo: "team/repo" }
    const { r, url } = await readFixture(() => json(withConnectors), opts)
    expect(r).toEqual({ ok: true, status: 200, data: withConnectors })
    expect(url).toBe(base + "/api/cli/delivery-repo?connectors=1&pluginSlug=plugin-a&repo=team%2Frepo")
    const empty = { ok: true, config: null, connectors: [], orchestrationPlugin: null, suggestedWorkspace: null }
    expect((await readFixture(() => json(empty), { connectors: true })).r)
      .toEqual({ ok: true, status: 200, data: empty })
  })

  test("alias requests and preserves the exact connector receipt", async () => {
    const { r, url } = await readFixture(() => json(withConnectors), { pluginSlug: "plugin-a" }, true)
    expect(r).toEqual({ ok: true, status: 200, data: withConnectors })
    expect(url).toBe(base + "/api/cli/delivery-repo?connectors=1&pluginSlug=plugin-a")
  })

  for (const [label, data] of [
    ["null", null], ["array", []], ["text", "ok"], ["empty object", {}],
    ["explicit false", { ok: false, config }], ["string ok", { ok: "true", config }],
    ["missing config", { ok: true }], ["contradictory error", { ok: true, config, error: "supplier failed" }],
    ["false config", { ok: true, config: false }], ["array config", { ok: true, config: [] }],
    ["empty config", { ok: true, config: {} }],
    ["foreign config slug", { ok: true, config: { ...config, slug: "other/repo" } }],
    ["missing branch", { ok: true, config: { ...config, defaultBranch: undefined } }],
    ["invalid token marker", { ok: true, config: { ...config, hasToken: "false" } }],
    ["invalid clone path", { ok: true, config: { ...config, clonePath: false } }],
    ["invalid supplied optional list", { ok: true, config, connectors: null }],
    ["invalid supplied optional workspace", { ok: true, config, suggestedWorkspace: 3 }],
  ] as const) {
    test(`unconfirmed ${label} is not a successful read`, async () => {
      const { r } = await readFixture(() => json(data))
      expect(r.ok).toBe(false)
      expect(r.status).toBe(200)
      expect(r.error).toContain(unconfirmed)
      expect(r.data).toEqual(JSON.parse(JSON.stringify(data)))
    })
  }

  for (const [label, data] of [
    ["missing list", { ...withConnectors, connectors: undefined }],
    ["null list", { ...withConnectors, connectors: null }],
    ["object list", { ...withConnectors, connectors: {} }],
    ["missing plugin", { ...withConnectors, orchestrationPlugin: undefined }],
    ["foreign plugin", { ...withConnectors, orchestrationPlugin: "plugin-other" }],
    ["wrong null plugin", { ...withConnectors, orchestrationPlugin: null }],
    ["missing workspace", { ...withConnectors, suggestedWorkspace: undefined }],
    ["invalid workspace", { ...withConnectors, suggestedWorkspace: [] }],
  ] as const) {
    test(`requested connectors with ${label} is unconfirmed, not an empty list`, async () => {
      const { r } = await readFixture(() => json(data), { connectors: true, pluginSlug: "plugin-a" })
      expect(r.ok).toBe(false)
      expect(r.status).toBe(200)
      expect(r.error).toContain(unconfirmed)
      expect(r.data).toEqual(JSON.parse(JSON.stringify(data)))
    })
  }

  test("keeps raw row strings, future statuses and historical requirement markers unchanged", async () => {
    const data = {
      ...withConnectors,
      connectors: [
        { id: " legacy ", label: "", status: "future-status", required: null, extra: "raw" },
        { id: "undefined", label: "unreported", status: "pending", required: "legacy" },
        { id: "", label: " ", status: "unknown", metadata: { note: "raw" } },
      ],
    }
    const { r } = await readFixture(() => json(data), { connectors: true, pluginSlug: "plugin-a" })
    expect(r).toEqual({ ok: true, status: 200, data })
  })

  for (const [label, row] of [
    ["null", null], ["number", 42], ["array", ["pending"]], ["empty object", {}],
    ["missing id", { label: "A", status: "pending" }],
    ["missing label", { id: "a", status: "pending" }],
    ["missing status", { id: "a", label: "A" }],
    ["numeric id", { id: 7, label: "A", status: "pending" }],
    ["null label", { id: "a", label: null, status: "pending" }],
    ["boolean status", { id: "a", label: "A", status: false }],
    ["object status", { id: "a", label: "A", status: { state: "pending" } }],
  ] as const) {
    test(`malformed connector row ${label} makes the whole requested list unconfirmed`, async () => {
      const data = { ...withConnectors, connectors: [connectors[0], row] }
      const { r } = await readFixture(() => json(data), { connectors: true, pluginSlug: "plugin-a" })
      expect(r.ok).toBe(false)
      expect(r.status).toBe(200)
      expect(r.error).toContain(unconfirmed)
      expect(r.data).toEqual(JSON.parse(JSON.stringify(data)))
    })
  }

  test("malformed unsolicited connector row is not a confirmed repo read", async () => {
    const data = { ok: true, config, connectors: [null] }
    const { r } = await readFixture(() => json(data))
    expect(r.ok).toBe(false)
    expect(r.status).toBe(200)
    expect(r.error).toContain(unconfirmed)
    expect(r.data).toEqual(data)
  })

  for (const status of [201, 202, 206]) {
    test(`HTTP ${status} cannot stand in for the exact 200 read receipt`, async () => {
      const { r } = await readFixture(() => json({ ok: true, config }, status))
      expect(r.ok).toBe(false)
      expect(r.status).toBe(status)
      expect(r.error).toContain(unconfirmed)
    })
  }

  test("invalid JSON or empty HTTP 200 is unconfirmed", async () => {
    for (const body of ["not-json", ""]) {
      const { r } = await readFixture(() => new Response(body, { status: 200 }))
      expect(r.ok).toBe(false)
      expect(r.status).toBe(200)
      expect(r.data).toBeNull()
      expect(r.error).toContain(unconfirmed)
    }
  })

  test("ordinary HTTP and network errors retain the observed error", async () => {
    for (const status of [400, 401, 403, 404, 500]) {
      const data = { error: "observed read error" }
      const { r } = await readFixture(() => json(data, status))
      expect(r).toEqual({ ok: false, status, data, error: data.error })
    }
    const { r } = await readFixture(async () => { throw new Error("observed network failure") })
    expect(r.ok).toBe(false)
    expect(r.status).toBe(0)
    expect(r.data).toBeNull()
    expect(r.error).toContain("observed network failure")
  })

  test("rejected response body and malformed transport errors remain unconfirmed", async () => {
    const stream = new ReadableStream({
      start(controller) { controller.error(new Error("private body marker")) },
    })
    for (const response of [new Response(stream, { status: 200 }), json({ error: 7 }, 403)]) {
      const { r } = await readFixture(() => response)
      expect(r.ok).toBe(false)
      expect(r.status).toBe(0)
      expect(r.data).toBeNull()
      expect(r.error).toContain(unconfirmed)
      expect(r.error).not.toContain("private body marker")
    }
  })

  test("reply is checked against the original requested connector scope", async () => {
    let calls = 0
    let wire = ""
    let release!: () => void
    let entered!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const ready = new Promise<void>((resolve) => { entered = resolve })
    const opts = { connectors: true, pluginSlug: " plugin-a ", serverUrl: base }
    const previous = globalThis.fetch
    globalThis.fetch = (async (url: RequestInfo | URL) => {
      calls++
      wire = String(url)
      entered()
      await gate
      return json({ ...withConnectors, orchestrationPlugin: "other" })
    }) as typeof fetch
    try {
      const pending = fetchCliDeliveryRepo(opts)
      await ready
      opts.connectors = false
      opts.pluginSlug = "other"
      release()
      const r = await pending
      expect(calls).toBe(1)
      expect(wire).toBe(base + "/api/cli/delivery-repo?connectors=1&pluginSlug=plugin-a")
      expect(r.ok).toBe(false)
      expect(r.error).toContain(unconfirmed)
    } finally {
      release()
      globalThis.fetch = previous
    }
  })
})

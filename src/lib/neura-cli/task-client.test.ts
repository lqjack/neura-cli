import { describe, test } from "bun:test"
import assert from "node:assert/strict"
import { runCollabTaskAction } from "./task-client"

const serverUrl = "https://fixture.invalid"
const taskId = "task/a ?"
const action = "slack.post_summary"
const connectorId = "slack"
const payload = { synthetic: true, note: "unchanged" }
const completed = { ok: true, status: "completed", action, connectorId, result: { delivered: true } }
const unconfirmed = "Action result was not confirmed by a matching completion receipt. Check the task before retrying."

async function runFixture(
  reply: () => Response | Promise<Response>,
  requestedAction = action,
  requestedConnector: string | null = connectorId,
) {
  const originalFetch = globalThis.fetch
  const calls: Array<{ url: string; method?: string; body: unknown }> = []
  globalThis.fetch = (async (url, init) => {
    calls.push({
      url: String(url),
      method: init?.method,
      body: JSON.parse(String(init?.body)),
    })
    return reply()
  }) as typeof fetch
  try {
    const result = await runCollabTaskAction({
      taskId,
      action: requestedAction,
      connectorId: requestedConnector === null ? undefined : requestedConnector,
      payload,
      serverUrl,
    })
    return result
  } finally {
    globalThis.fetch = originalFetch
    assert.deepEqual(calls, [{
      url: serverUrl + "/api/collab/task%2Fa%20%3F/actions",
      method: "POST",
      body: { action: requestedAction, ...(requestedConnector === null ? {} : { connectorId: requestedConnector }), payload },
    }], "must dispatch exactly one unchanged request; never retry an uncertain action")
  }
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  })
}

type ActionInput = Parameters<typeof runCollabTaskAction>[0]

function makeRaceInput(): ActionInput {
  return { taskId, action, connectorId, payload, serverUrl }
}

async function runInFlightFixture(
  input: ActionInput,
  body: unknown,
  afterDispatch: () => void,
  expectedBody: Record<string, unknown>,
) {
  const originalFetch = globalThis.fetch
  const calls: Array<{ url: string; method?: string; body: unknown }> = []
  let release!: () => void
  const gate = new Promise<void>((resolve) => { release = resolve })
  globalThis.fetch = (async (url, init) => {
    calls.push({
      url: String(url),
      method: init?.method,
      body: JSON.parse(String(init?.body)),
    })
    await gate
    return json(body)
  }) as typeof fetch
  try {
    const result = runCollabTaskAction(input)
    assert.equal(calls.length, 1, "request must be captured before the response is released")
    afterDispatch()
    release()
    return await result
  } finally {
    release()
    globalThis.fetch = originalFetch
    assert.deepEqual(calls, [{
      url: serverUrl + "/api/collab/task%2Fa%20%3F/actions",
      method: "POST",
      body: expectedBody,
    }], "response identity must bind to the one actual dispatched body")
  }
}

const originalRaceBody = { action, connectorId, payload }
const foreignCompleted = { ...completed, action: "gmail.send", connectorId: "gmail" }
const foreignFailure = { ok: false, status: "failed", action: "gmail.send", connectorId: "gmail", error: "foreign-result" }

describe("task-client action receipt", () => {
  test("in-flight caller mutation does not reject original completed receipt", async () => {
    const input = makeRaceInput()
    const r = await runInFlightFixture(input, completed, () => {
      Object.assign(input, { action: "gmail.send", connectorId: "gmail" })
    }, originalRaceBody)
    assert.deepEqual(r, { ok: true, status: 200, data: completed })
  })

  test("in-flight caller mutation cannot authorize a foreign completion", async () => {
    const input = makeRaceInput()
    const r = await runInFlightFixture(input, foreignCompleted, () => {
      Object.assign(input, { action: "gmail.send", connectorId: "gmail" })
    }, originalRaceBody)
    assert.deepEqual(r, { ok: false, status: 200, data: foreignCompleted, error: unconfirmed })
  })

  test("in-flight connector-only mutation cannot authorize a foreign connector", async () => {
    const input = makeRaceInput()
    const body = { ...completed, connectorId: "gmail" }
    const r = await runInFlightFixture(input, body, () => { input.connectorId = "gmail" }, originalRaceBody)
    assert.deepEqual(r, { ok: false, status: 200, data: body, error: unconfirmed })
  })

  test("adding connector in flight cannot authorize unexpected echo for originally omitted connector", async () => {
    const input = makeRaceInput()
    delete input.connectorId
    const r = await runInFlightFixture(input, completed, () => { input.connectorId = connectorId }, { action, payload })
    assert.deepEqual(r, { ok: false, status: 200, data: completed, error: unconfirmed })
  })

  test("in-flight caller mutation cannot classify a foreign negative as this action's error", async () => {
    const input = makeRaceInput()
    const r = await runInFlightFixture(input, foreignFailure, () => {
      Object.assign(input, { action: "gmail.send", connectorId: "gmail" })
    }, originalRaceBody)
    assert.deepEqual(r, { ok: false, status: 200, data: foreignFailure, error: unconfirmed })
  })

  test("original omitted connector receipt remains valid after caller adds a connector", async () => {
    const input = makeRaceInput()
    delete input.connectorId
    const { connectorId: _omitted, ...body } = completed
    const r = await runInFlightFixture(input, body, () => { input.connectorId = connectorId }, { action, payload })
    assert.deepEqual(r, { ok: true, status: 200, data: body })
  })

  test("captures action and connector getters once without re-reading caller state", async () => {
    const input = makeRaceInput()
    let actionReads = 0
    let connectorReads = 0
    Object.defineProperties(input, {
      action: { get: () => ++actionReads === 1 ? action : "gmail.send" },
      connectorId: { get: () => ++connectorReads === 1 ? connectorId : "gmail" },
    })
    const r = await runInFlightFixture(input, completed, () => {}, originalRaceBody)
    assert.deepEqual(r, { ok: true, status: 200, data: completed })
    assert.equal(actionReads, 1)
    assert.equal(connectorReads, 1)
  })

  test("malformed nonstring JS action is never coerced into a confirmed receipt", async () => {
    const input = makeRaceInput()
    input.action = 7 as unknown as string
    const body = { ...completed, action: "7" }
    const r = await runInFlightFixture(input, body, () => {}, { action: 7, connectorId, payload })
    assert.deepEqual(r, { ok: false, status: 200, data: body, error: unconfirmed })
  })

  test("malformed nonstring JS connector is not treated as omitted or normalized", async () => {
    const input = makeRaceInput()
    input.connectorId = null as unknown as string
    const { connectorId: _omitted, ...body } = completed
    const r = await runInFlightFixture(input, body, () => {}, { action, connectorId: null, payload })
    assert.deepEqual(r, { ok: false, status: 200, data: body, error: unconfirmed })
  })

  test("current explicit completed same-action receipt retains raw result", async () => {
    const r = await runFixture(() => json(completed))
    assert.deepEqual(r, { ok: true, status: 200, data: completed })
  })

  test("server trims action, request body remains unchanged", async () => {
    const r = await runFixture(() => json(completed), "  " + action + " ")
    assert.deepEqual(r, { ok: true, status: 200, data: completed })
  })

  test("completed suppressed provider result is not reinterpreted", async () => {
    const body = {
      ok: true, status: "completed", action: "wechat.post_interactive", connectorId: "wechat_bridge",
      mcpServerId: "synthetic", mode: "bridge_http_interactive",
      result: { delivered: 0, suppressed: true },
    }
    const r = await runFixture(() => json(body), body.action, body.connectorId)
    assert.deepEqual(r, { ok: true, status: 200, data: body })
  })

  test("completed result may be null or provider-defined without changing the receipt", async () => {
    const body = { ...completed, result: null }
    assert.deepEqual(await runFixture(() => json(body)), { ok: true, status: 200, data: body })
  })

  test("raw explicit connector spelling is preserved and matches the server echo", async () => {
    const body = { ...completed, connectorId: "  Slack  " }
    const r = await runFixture(() => json(body), action, body.connectorId)
    assert.deepEqual(r, { ok: true, status: 200, data: body })
  })

  test("a programmatic explicit empty connector is distinct from omission", async () => {
    const body = { ...completed, connectorId: "" }
    const r = await runFixture(() => json(body), action, "")
    assert.deepEqual(r, { ok: true, status: 200, data: body })
  })

  test("omitted connector requires the route's omitted echo", async () => {
    const { connectorId: _omitted, ...body } = completed
    const r = await runFixture(() => json(body), action, null)
    assert.deepEqual(r, { ok: true, status: 200, data: body })
  })

  test("explicit connector must not accept a missing connector echo", async () => {
    const { connectorId: _omitted, ...body } = completed
    const r = await runFixture(() => json(body))
    assert.deepEqual(r, { ok: false, status: 200, data: body, error: unconfirmed })
  })

  for (const wrongConnector of ["gmail", "Slack", "", " slack ", null, 17]) {
    test("explicit connector echo mismatch or malformed: " + JSON.stringify(wrongConnector), async () => {
      const body = { ...completed, connectorId: wrongConnector }
      const r = await runFixture(() => json(body))
      assert.deepEqual(r, { ok: false, status: 200, data: body, error: unconfirmed })
    })
  }

  for (const unexpectedConnector of ["slack", "", null, 17]) {
    test("unexpected connector echo for omitted input: " + JSON.stringify(unexpectedConnector), async () => {
      const body = { ...completed, connectorId: unexpectedConnector }
      const r = await runFixture(() => json(body), action, null)
      assert.deepEqual(r, { ok: false, status: 200, data: body, error: unconfirmed })
    })
  }

  test("reported negative for a different connector is unconfirmed", async () => {
    const body = { ok: false, status: "failed", action, connectorId: "gmail", error: "provider failed" }
    const r = await runFixture(() => json(body))
    assert.deepEqual(r, { ok: false, status: 200, data: body, error: unconfirmed })
  })

  test("reported negative with exact connector echo preserves the error", async () => {
    const body = { ok: false, status: "failed", action, connectorId, error: "provider failed" }
    const r = await runFixture(() => json(body))
    assert.deepEqual(r, { ok: false, status: 200, data: body, error: "provider failed" })
  })

  test("reported negative with unexpected connector on omitted input is unconfirmed", async () => {
    const body = { ok: false, status: "failed", action, connectorId, error: "provider failed" }
    const r = await runFixture(() => json(body), action, null)
    assert.deepEqual(r, { ok: false, status: 200, data: body, error: unconfirmed })
  })

  for (const [label, body] of [
    ["null body", null],
    ["array body", [{ ...completed }]],
    ["string body", "completed"],
    ["number body", 1],
    ["missing receipt ok", { status: "completed", action }],
    ["nonboolean ok", { ...completed, ok: "true" }],
    ["missing status", { ok: true, action }],
    ["missing action", { ok: true, status: "completed" }],
    ["legacy bare affirmative without completed/action binding", { ok: true }],
    ["pending status", { ...completed, status: "pending" }],
    ["accepted status", { ...completed, status: "accepted" }],
    ["noncanonical status", { ...completed, status: "COMPLETED" }],
    ["different action", { ...completed, action: "gmail.send" }],
    ["nonstring action", { ...completed, action: 12 }],
    ["contradictory success and error", { ...completed, error: "provider failed" }],
    ["malformed success error", { ...completed, error: { message: "failed" } }],
    ["contradictory negative and completed", { ...completed, ok: false, error: "provider failed" }],
    ["negative for a different action", { ok: false, action: "gmail.send", error: "failed" }],
  ] as const) {
    test("unconfirmed: " + label, async () => {
      const r = await runFixture(() => json(body))
      assert.deepEqual(r, { ok: false, status: 200, data: body, error: unconfirmed })
    })
  }

  test("HTTP 204 with no receipt remains unconfirmed", async () => {
    const r = await runFixture(() => new Response(null, { status: 204 }))
    assert.deepEqual(r, { ok: false, status: 204, data: null, error: unconfirmed })
  })

  test("HTTP 202 with pending action remains unconfirmed", async () => {
    const body = { ...completed, status: "accepted" }
    const r = await runFixture(() => json(body, 202))
    assert.deepEqual(r, { ok: false, status: 202, data: body, error: unconfirmed })
  })

  for (const status of [201, 202, 206]) {
    test("non-contract HTTP success status with a completed body is unconfirmed: " + status, async () => {
      const r = await runFixture(() => json(completed, status))
      assert.deepEqual(r, { ok: false, status, data: completed, error: unconfirmed })
    })
  }

  test("explicit negative application receipt preserves reported error and body", async () => {
    const body = { ok: false, action, status: "failed", error: " Provider rejected " }
    const r = await runFixture(() => json(body))
    assert.deepEqual(r, { ok: false, status: 200, data: body, error: "Provider rejected" })
  })

  test("explicit negative without message preserves body and uses a generic reported error", async () => {
    const body = { ok: false }
    const r = await runFixture(() => json(body))
    assert.deepEqual(r, { ok: false, status: 200, data: body, error: "Server reported that the action failed." })
  })

  for (const status of [400, 403, 409, 502]) {
    test("HTTP failure remains transport error: " + status, async () => {
      const body = { error: "HTTP failure", action }
      const r = await runFixture(() => json(body, status))
      assert.deepEqual(r, { ok: false, status, data: body, error: "HTTP failure" })
    })
  }

  test("non-JSON HTTP response stays an existing desk-client parse error", async () => {
    const r = await runFixture(() => new Response("not JSON", { status: 200 }))
    assert.deepEqual(r, { ok: false, status: 200, data: null, error: "not JSON" })
  })

  test("network error stays an error without a second request", async () => {
    const r = await runFixture(() => { throw new TypeError("synthetic network unavailable") })
    assert.deepEqual(r, { ok: false, status: 0, data: null, error: "synthetic network unavailable" })
  })
})

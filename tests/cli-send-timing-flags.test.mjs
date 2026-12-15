import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"

const launcher = fileURLToPath(new URL("../bin/neura.js", import.meta.url))

async function send(args, submit = { taskId: "fixture/flags", status: "queued" }, {
  json = true,
  captureSubmit = false,
  result = { taskId: "fixture/flags", status: "completed", done: true },
  interimPoll,
} = {}) {
  const home = mkdtempSync(join(tmpdir(), "neura-send-flags-"))
  const calls = []
  let submitted
  let pollCount = 0
  const server = createServer(async (req, res) => {
    calls.push([req.method, req.url])
    if (captureSubmit && req.method === "POST") {
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      submitted = JSON.parse(Buffer.concat(chunks).toString("utf8"))
    } else {
      req.resume()
    }
    res.setHeader("content-type", "application/json")
    if (req.method === "POST") res.statusCode = 202
    res.end(JSON.stringify(req.method === "POST"
      ? submit
      : (++pollCount === 1 && interimPoll ? interimPoll : result)))
  })
  await new Promise((ok, reject) => server.once("error", reject).listen(0, "127.0.0.1", ok))
  try {
    const url = "http://127.0.0.1:" + server.address().port
    return await new Promise((ok, reject) => {
      const p = spawn(process.execPath,
        [launcher, "send", "test flags", "--server", url, ...(json ? ["--json"] : []), ...args],
        { cwd: home, env: { PATH: process.env.PATH, HOME: home, USERPROFILE: home }, timeout: 5_000 })
      let stdout = "", stderr = ""
      p.stdout.on("data", data => stdout += data)
      p.stderr.on("data", data => stderr += data)
      p.once("error", reject).once("close", (code, signal) => ok({ code, signal, stdout, stderr, calls, ...(captureSubmit ? { submitted } : {}) }))
    })
  } finally {
    server.closeAllConnections()
    await new Promise(ok => server.close(ok))
    rmSync(home, { recursive: true, force: true })
  }
}

for (const [name, args] of [
  ["timeout", ["--timeout", "typo"]],
  ["timeout", ["--timeout", "1e309"]],
  ["poll", ["--poll"]],
]) {
  test(`rejects ${args.join(" ")} before submitting`, async () => {
    assert.deepEqual(await send(args), {
      code: 1, signal: null, stdout: "", calls: [],
      stderr: `invalid --${name}: expected non-negative finite seconds\n`,
    })
  })
}

for (const args of [[], ["--timeout", "1.5", "--poll", "0"]]) {
  test(`accepts ${args.length ? "finite explicit values" : "omitted defaults"}`, async () => {
    const r = await send(args)
    assert.equal(r.code, 0, r.stderr)
    assert.equal(JSON.parse(r.stdout).result.done, true)
    assert.deepEqual(r.calls, [["POST", "/api/cli/send"], ["GET", "/api/cli/tasks/fixture%2Fflags"]])
  })
}


for (const [label, taskId] of [["missing", undefined], ["numeric", 42], ["blank", "  "]]) {
  test(`rejects a ${label} acknowledgement without polling or writing a JSON result`, async () => {
    const r = await send([], { taskId, status: "queued" })
    assert.equal(r.code, 1)
    assert.equal(r.signal, null)
    assert.equal(r.stdout, "")
    assert.deepEqual(r.calls, [["POST", "/api/cli/send"]])
    assert.match(r.stderr,
      /^\[NeuraCLI\] send server=http:\/\/127\.0\.0\.1:\d+\nInvalid send response: expected nonempty task ID\n$/)
  })
}


const report = "ERROR: The onboarding issue was traced to an archived configuration. The report documents the resolved support case and the verified change."
const ordinaryReport = "The verified onboarding correction was documented and sent back to the support team with the original case reference."
const reportCases = [
  ["literal ERROR prefix", { status: "completed", done: true, finalReport: report }, 0, report],
  ["ordinary validated report", { status: "completed", done: true, finalReport: ordinaryReport }, 0, ordinaryReport],
  ["rejected report", { status: "completed", done: true, finalReport: "short" }, 1,
    "ERROR: no agent token usage recorded and report too short — likely non-LLM output"],
  ["infrastructure error report", { status: "completed", done: true, finalReport: "Error: LiteLLM did not return a result." }, 1,
    "ERROR: infra error text in task output — fix LiteLLM / connection settings"],
  ["approval without a report", { status: "awaiting_approval", done: false }, 0,
    "(status=awaiting_approval, no finalReport yet)"],
  ["failed with a parenthesized diagnostic", { status: "failed", done: true, errorMessage: "(not authorized)" }, 1,
    "(not authorized)"],
]
for (const [label, snap, code, expected] of reportCases) {
  test(`sets exit status from the task outcome for ${label}`, async () => {
    const result = { taskId: "fixture/flags", ...snap }
    const text = await send([], undefined, { json: false, result })
    assert.equal(text.signal, null)
    assert.equal(text.stdout, expected + "\n")
    assert.deepEqual(text.calls, [["POST", "/api/cli/send"], ["GET", "/api/cli/tasks/fixture%2Fflags"]])
    assert.equal(text.code, code, text.stderr)
    if (snap.status === "awaiting_approval") assert.match(text.stderr, /awaiting approval — open NeuraDesk/)
  })
}
test("keeps the completed report intact in JSON mode", async () => {
  const result = { taskId: "fixture/flags", status: "completed", done: true, finalReport: report }
  const response = await send([], undefined, { result })
  assert.equal(response.code, 0, response.stderr)
  assert.deepEqual(JSON.parse(response.stdout).result, result)
  assert.deepEqual(response.calls, [["POST", "/api/cli/send"], ["GET", "/api/cli/tasks/fixture%2Fflags"]])
})

for (const [label, status] of [["missing", undefined], ["numeric", 42], ["blank", "  "]]) {
  for (const json of [true, false]) {
    test(`rejects a ${label} poll status without claiming a result in ${json ? "JSON" : "text"} mode`, async () => {
      const r = await send([], undefined, { json, result: { taskId: "fixture/flags", status, done: true } })
      assert.equal(r.code, 1)
      assert.equal(r.signal, null)
      assert.equal(r.stdout, "")
      assert.match(r.stderr, /Task "fixture\/flags" was acknowledged, but its status could not be read: Invalid poll response: expected nonempty status/)
      assert.deepEqual(r.calls, [["POST", "/api/cli/send"], ["GET", "/api/cli/tasks/fixture%2Fflags"]])
    })
  }
}

test("preserves a known approval hold without claiming completion", async () => {
  const result = { taskId: "fixture/flags", status: "pending_review", done: false }
  const r = await send([], undefined, { result })
  assert.equal(r.code, 0, r.stderr)
  assert.deepEqual(JSON.parse(r.stdout).result, result)
  assert.deepEqual(r.calls, [["POST", "/api/cli/send"], ["GET", "/api/cli/tasks/fixture%2Fflags"]])
})

test("keeps tracking an unrecognized nonterminal status without resubmitting", async () => {
  const result = { taskId: "fixture/flags", status: "completed", done: true }
  const interimPoll = { taskId: "fixture/flags", status: "provider-future-status", done: false }
  const r = await send(["--timeout", "3", "--poll", "0"], undefined, { result, interimPoll })
  assert.equal(r.code, 0, r.stderr)
  assert.deepEqual(JSON.parse(r.stdout).result, result)
  assert.deepEqual(r.calls, [
    ["POST", "/api/cli/send"], ["GET", "/api/cli/tasks/fixture%2Fflags"], ["GET", "/api/cli/tasks/fixture%2Fflags"],
  ])
})

for (const json of [true, false]) {
  test(`does not accept completion for an unrecognized status in ${json ? "JSON" : "text"} mode`, async () => {
    const result = { taskId: "fixture/flags", status: "provider-future-status", done: true }
    const r = await send([], undefined, { json, result })
    assert.equal(r.code, 1)
    assert.equal(r.signal, null)
    assert.equal(r.stdout, "")
    assert.match(r.stderr, /Task "fixture\/flags" was acknowledged, but its status could not be read: Invalid poll response: done flag contradicts legacy task status/)
    assert.deepEqual(r.calls, [["POST", "/api/cli/send"], ["GET", "/api/cli/tasks/fixture%2Fflags"]])
  })
}

for (const status of ["pending_review", "awaiting_approval"]) {
  test(`keeps the handoff for an untrusted preliminary report in ${status}`, async () => {
    const submit = { taskId: "fixture/flags", status: "queued", deskPath: "/collab/fixture-case" }
    const result = { taskId: submit.taskId, status, done: false, finalReport: "Draft summary" }
    const text = await send([], submit, { json: false, result })
    assert.equal(text.code, 1)
    assert.equal(text.signal, null)
    assert.equal(text.stdout, "ERROR: no agent token usage recorded and report too short — likely non-LLM output\n")
    assert.match(text.stderr, /\[send\] awaiting approval — open \/collab\/fixture-case\n/)
    assert.deepEqual(text.calls, [["POST", "/api/cli/send"], ["GET", "/api/cli/tasks/fixture%2Fflags"]])
    const json = await send([], submit, { result })
    assert.equal(json.code, 0)
    assert.deepEqual(JSON.parse(json.stdout), { submit, result })
    assert.doesNotMatch(json.stderr, /awaiting approval — open/)
    assert.deepEqual(json.calls, text.calls)
  })
}

test("does not emit an approval handoff for a rejected terminal report", async () => {
  const submit = { taskId: "fixture/flags", status: "queued", deskPath: "/collab/fixture-case" }
  const result = { taskId: submit.taskId, status: "completed", done: true, finalReport: "Draft summary" }
  const text = await send([], submit, { json: false, result })
  assert.equal(text.code, 1)
  assert.doesNotMatch(text.stderr, /awaiting approval — open/)
  assert.deepEqual(text.calls, [["POST", "/api/cli/send"], ["GET", "/api/cli/tasks/fixture%2Fflags"]])
})

for (const [label, args, expected] of [
  ["an empty compact metric", ["--metric", "duration="], undefined],
  ["a whitespace compact metric", ["--metric", "duration=  "], undefined],
  ["a whitespace named metric", ["--metric-duration", "  "], undefined],
  ["explicit zero in compact form", ["--metric", "duration=0"], { duration: 0 }],
  ["explicit zero in named form", ["--metric-duration", "0"], { duration: 0 }],
  ["mixed valid and missing metrics", ["--metric", "ratio=2.5,offset=-0.75,missing= ,invalid=oops", "--metric-count", "3"], { ratio: 2.5, offset: -0.75, count: 3 }],
  ["invalid metrics only", ["--metric", "duration=oops", "--metric-count", "nope"], undefined],
]) {
  test(`submits the correct measured values for ${label}`, async () => {
    const r = await send(args, undefined, { captureSubmit: true })
    assert.equal(r.code, 0, r.stderr)
    assert.equal(JSON.parse(r.stdout).result.done, true)
    assert.deepEqual(r.calls, [["POST", "/api/cli/send"], ["GET", "/api/cli/tasks/fixture%2Fflags"]])
    assert.equal(Object.hasOwn(r.submitted, "metricActuals"), expected !== undefined)
    assert.deepEqual(r.submitted.metricActuals, expected)
  })
}

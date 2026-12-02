import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"

const launcher = fileURLToPath(new URL("../bin/neura.js", import.meta.url))

async function send(args, submit = { taskId: "fixture/flags", status: "queued" }) {
  const home = mkdtempSync(join(tmpdir(), "neura-send-flags-"))
  const calls = []
  const server = createServer((req, res) => {
    calls.push([req.method, req.url])
    req.resume()
    res.setHeader("content-type", "application/json")
    if (req.method === "POST") res.statusCode = 202
    res.end(JSON.stringify(req.method === "POST"
      ? submit
      : { taskId: "fixture/flags", status: "completed", done: true }))
  })
  await new Promise((ok, reject) => server.once("error", reject).listen(0, "127.0.0.1", ok))
  try {
    const url = "http://127.0.0.1:" + server.address().port
    return await new Promise((ok, reject) => {
      const p = spawn(process.execPath,
        [launcher, "send", "test flags", "--server", url, "--json", ...args],
        { cwd: home, env: { PATH: process.env.PATH, HOME: home, USERPROFILE: home }, timeout: 5_000 })
      let stdout = "", stderr = ""
      p.stdout.on("data", data => stdout += data)
      p.stderr.on("data", data => stderr += data)
      p.once("error", reject).once("close", (code, signal) => ok({ code, signal, stdout, stderr, calls }))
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

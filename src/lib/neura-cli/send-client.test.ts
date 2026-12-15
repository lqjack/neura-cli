import { describe, expect, test } from "bun:test"
import { formatTaskResult, runSendMessage } from "@/lib/neura-cli/send-client"

describe("send-client (standalone)", () => {
  test("formatTaskResult prefers finalReport with real-AI proof", () => {
    const report = "这是一份通过 NeuraCLI 返回的真实 LLM 分析报告，包含足够长度。"
    expect(
      formatTaskResult({
        taskId: "t1",
        status: "completed",
        done: true,
        finalReport: report,
        agentOutputs: [{ tokensUsed: 1200, output: report }],
      }),
    ).toBe(report)
  })

  test("formatTaskResult rejects legacy mock finalReport", () => {
    const out = formatTaskResult({
      taskId: "t1",
      status: "completed",
      done: true,
      finalReport: "[Local dev mock — AI backend unreachable]",
      agentOutputs: [{ tokensUsed: 10 }],
    })
    expect(out.startsWith("ERROR:")).toBe(true)
  })
})

describe("tracking after send acknowledgement", () => {
  const taskId = "fixture/task-one"

  const acknowledgements = [
    { label: "keeps the acknowledged slash ID when first poll fails", replyId: taskId },
    { label: "does not invent an ID when the acknowledgement is missing", replyId: undefined },
    { label: "does not poll a numeric acknowledgement ID", replyId: 42 },
    { label: "does not poll a blank acknowledgement ID", replyId: "  " },
  ]
  for (const { label, replyId } of acknowledgements) {
    test(label, async () => {
      const calls: string[] = []
      const server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch(request) {
          const path = new URL(request.url).pathname
          calls.push(`${request.method} ${path}`)
          if (request.method === "POST" && path === "/api/cli/send") {
            return Response.json({ taskId: replyId, status: "queued" }, { status: 202 })
          }
          if (request.method === "GET" && path === "/api/cli/tasks/fixture%2Ftask-one") {
            return Response.json({ error: "fixture poll unavailable" }, { status: 503 })
          }
          return new Response(null, { status: 404 })
        },
      })
      try {
        let failure: unknown
        try {
          await runSendMessage("fixture", { serverUrl: server.url.origin, timeoutMs: 5_000 })
        } catch (e) {
          failure = e
        }
        expect(failure).toBeInstanceOf(Error)
        if (replyId === taskId) {
          expect(failure).toMatchObject({ name: "CliTaskTrackingError", taskId })
          expect((failure as Error).message).toContain(taskId)
          expect((failure as Error).cause).toBeInstanceOf(Error)
          expect(calls).toEqual(["POST /api/cli/send", "GET /api/cli/tasks/fixture%2Ftask-one"])
        } else {
          expect(calls).toEqual(["POST /api/cli/send"])
          expect(failure).not.toHaveProperty("taskId")
          expect((failure as Error).message).toBe("Invalid send response: expected nonempty task ID")
        }
      } finally {
        server.stop(true)
      }
    })
  }
})

describe("tracking deadline after acknowledgement", () => {
  const taskId = "fixture/deadline"
  for (const lateResult of [true, false]) {
    test(lateResult ? "does not accept a completed result after the deadline" :
      "does not sleep through a long interval after the deadline", async () => {
      const calls: string[] = []
      const server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        async fetch(request) {
          const path = new URL(request.url).pathname
          calls.push(`${request.method} ${path}`)
          if (request.method === "POST" && path === "/api/cli/send") {
            return Response.json({ taskId, status: "queued" }, { status: 202 })
          }
          if (request.method === "GET" && path === "/api/cli/tasks/fixture%2Fdeadline") {
            if (lateResult) await Bun.sleep(1_250)
            return Response.json({ taskId, status: lateResult ? "completed" : "queued", done: lateResult })
          }
          return new Response(null, { status: 404 })
        },
      })
      try {
        const started = performance.now()
        const tracked = runSendMessage("fixture", {
          serverUrl: server.url.origin, timeoutMs: 350, pollMs: 1_500,
        })
        await expect(tracked).rejects.toMatchObject({
          name: "CliTaskTrackingError", taskId,
          cause: expect.objectContaining({
            message: "tracking timed out after 350ms; check the existing task before resubmitting",
          }),
        })
        expect(performance.now() - started).toBeLessThan(1_000)
        expect(calls).toEqual(["POST /api/cli/send", "GET /api/cli/tasks/fixture%2Fdeadline"])
      } finally {
        server.stop(true)
      }
    })
  }
})

describe("completion flag in a successful poll response", () => {
  const taskId = "fixture/completion"
  for (const malformed of [true, false]) {
    test(malformed ? "does not treat a string false as completion" :
      "keeps polling a boolean false until a boolean true arrives", async () => {
      const calls: string[] = []
      const updates: boolean[] = []
      let reads = 0
      const server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch(request) {
          const path = new URL(request.url).pathname
          calls.push(`${request.method} ${path}`)
          if (request.method === "POST" && path === "/api/cli/send") {
            return Response.json({ taskId, status: "queued" }, { status: 202 })
          }
          if (request.method === "GET" && path === "/api/cli/tasks/fixture%2Fcompletion") {
            const done = ++reads === 2
            return Response.json({ taskId, status: done ? "completed" : "running", done: malformed ? "false" : done })
          }
          return new Response(null, { status: 404 })
        },
      })
      try {
        const tracking = runSendMessage("fixture", {
          serverUrl: server.url.origin,
          timeoutMs: 2_000,
          pollMs: 5,
          onStatus: snap => updates.push(snap.done),
        })
        if (malformed) {
          await expect(tracking).rejects.toMatchObject({
            name: "CliTaskTrackingError", taskId,
            cause: expect.objectContaining({ message: "Invalid poll response: expected boolean done flag" }),
          })
          expect(updates).toEqual([])
        } else {
          await expect(tracking).resolves.toMatchObject({ result: { done: true } })
          expect(updates).toEqual([false, true])
        }
        const get = "GET /api/cli/tasks/fixture%2Fcompletion"
        expect(calls).toEqual(malformed ? ["POST /api/cli/send", get] : ["POST /api/cli/send", get, get])
      } finally {
        server.stop(true)
      }
    })
  }
})

describe("task ID in a successful poll response", () => {
  const taskId = "fixture/slash-id"
  const cases = [
    { scenario: "matching slash ID", readId: taskId, error: null },
    { scenario: "missing ID", readId: undefined, error: "expected nonempty task ID" },
    { scenario: "malformed ID", readId: 17, error: "expected nonempty task ID" },
    { scenario: "blank ID", readId: " ", error: "expected nonempty task ID" },
    { scenario: "different ID", readId: "fixture/other", error: "task ID does not match the acknowledged task" },
  ] as const
  for (const { scenario, readId, error } of cases) {
    test(scenario, async () => {
      const calls: string[] = []
      const updates: string[] = []
      const server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch(request) {
          const path = new URL(request.url).pathname
          calls.push(`${request.method} ${path}`)
          if (request.method === "POST" && path === "/api/cli/send") {
            return Response.json({ taskId, status: "queued" }, { status: 202 })
          }
          if (request.method === "GET" && path === "/api/cli/tasks/fixture%2Fslash-id") {
            return Response.json({ taskId: readId, status: "completed", done: true })
          }
          return new Response(null, { status: 404 })
        },
      })
      try {
        const tracking = runSendMessage("fixture", {
          serverUrl: server.url.origin, timeoutMs: 2_000,
          onStatus: snap => updates.push(snap.taskId),
        })
        if (error) {
          await expect(tracking).rejects.toMatchObject({
            name: "CliTaskTrackingError", taskId,
            cause: expect.objectContaining({ message: `Invalid poll response: ${error}` }),
          })
          expect(updates).toEqual([])
        } else {
          await expect(tracking).resolves.toEqual({
            submit: { taskId, status: "queued" },
            result: { taskId, status: "completed", done: true },
          })
          expect(updates).toEqual([taskId])
        }
        expect(calls).toEqual(["POST /api/cli/send", "GET /api/cli/tasks/fixture%2Fslash-id"])
      } finally {
        server.stop(true)
      }
    })
  }
})

describe("optional terminal report text on status readback", () => {
  const taskId = "fixture/report-text"
  const fullReport = "The synthetic support report includes the original issue and the documented resolution."
  for (const [label, fields, invalid] of [
    ["non-text final report", { status: "completed", finalReport: { summary: "fixture" } }, "finalReport"],
    ["non-text error message", { status: "failed", errorMessage: 42 }, "errorMessage"],
    ["explicitly absent text", { status: "completed", finalReport: null, errorMessage: null }, undefined],
    ["readable terminal text", { status: "completed", finalReport: fullReport }, undefined],
  ] as const) {
    test(label, async () => {
      const requests: string[] = []
      const states: unknown[] = []
      const server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        async fetch(request) {
          requests.push(`${request.method} ${new URL(request.url).pathname}`)
          if (request.method === "POST") {
            await request.text()
            return Response.json({ taskId, status: "queued" }, { status: 202 })
          }
          return Response.json({ taskId, done: true, ...fields })
        },
      })
      try {
        const tracked = runSendMessage("fixture", { serverUrl: server.url.origin, timeoutMs: 5_000,
          onStatus: state => states.push(state) })
        if (invalid) {
          await expect(tracked).rejects.toMatchObject({
            name: "CliTaskTrackingError", taskId,
            cause: expect.objectContaining({ message: `Invalid poll response: expected ${invalid} to be a string or null` }),
          })
          expect(states).toEqual([])
        } else {
          const reply = await tracked
          expect(reply.result).toEqual({ taskId, done: true, ...fields })
          expect(states).toEqual([reply.result])
        }
        expect(requests).toEqual(["POST /api/cli/send", "GET /api/cli/tasks/fixture%2Freport-text"])
      } finally {
        server.stop(true)
      }
    })
  }
})

describe("Desk HTTP error readback", () => {
  const taskId = "fixture/http-error"
  for (const [label, error, expected] of [
    ["nested error", { kind: "fixture-unavailable" }, "HTTP 503"],
    ["numeric error", 503, "HTTP 503"],
    ["boolean error", false, "HTTP 503"],
    ["text error", "  service temporarily unavailable  ", "service temporarily unavailable"],
  ] as const) {
    test(label + " preserves the HTTP read failure and acknowledged task ID", async () => {
      const requests: string[] = []
      const updates: unknown[] = []
      const server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch(request) {
          requests.push(request.method + " " + new URL(request.url).pathname)
          if (request.method === "POST") {
            return Response.json({ taskId, status: "queued" }, { status: 202 })
          }
          return Response.json({ error }, { status: 503 })
        },
      })
      try {
        await expect(runSendMessage("fixture", {
          serverUrl: server.url.origin, timeoutMs: 5_000, onStatus: state => updates.push(state),
        })).rejects.toMatchObject({
          name: "CliTaskTrackingError", taskId, cause: expect.objectContaining({ message: expected }),
        })
        expect(updates).toEqual([])
        expect(requests).toEqual(["POST /api/cli/send", "GET /api/cli/tasks/fixture%2Fhttp-error"])
      } finally {
        server.stop(true)
      }
    })
  }
})

describe("legacy Desk poll HTTP response", () => {
  const taskId = "fixture/poll-http"
  const completed = { taskId, status: "completed", done: true }
  for (const httpStatus of [200, 202, 206]) {
    test("requires a final status readback on HTTP " + httpStatus, async () => {
      const requests: string[] = []
      const updates: unknown[] = []
      const server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch(request) {
          requests.push(request.method + " " + new URL(request.url).pathname)
          if (request.method === "POST") {
            return Response.json({ taskId, status: "queued" }, { status: 202 })
          }
          return Response.json(completed, { status: httpStatus })
        },
      })
      try {
        const tracked = runSendMessage("fixture", {
          serverUrl: server.url.origin, timeoutMs: 5_000,
          onStatus: state => updates.push(state),
        })
        if (httpStatus === 200) {
          expect((await tracked).result).toEqual(completed)
          expect(updates).toEqual([completed])
        } else {
          await expect(tracked).rejects.toMatchObject({
            name: "CliTaskTrackingError", taskId,
            cause: expect.objectContaining({
              message: "Invalid poll response: expected HTTP 200 (received " + httpStatus + ")",
            }),
          })
          expect(updates).toEqual([])
        }
        expect(requests).toEqual(["POST /api/cli/send", "GET /api/cli/tasks/fixture%2Fpoll-http"])
      } finally {
        server.stop(true)
      }
    })
  }
})

describe("legacy Desk status and done agreement", () => {
  const taskId = "fixture/legacy-status"
  for (const [status, done, invalid, keepPolling] of [
    ["running", true, true, false],
    ["completed", false, true, false],
    ["failed", false, true, false],
    ["partial_success", false, true, false],
    ["awaiting_approval", true, true, false],
    ["pending_review", true, true, false],
    ["completed", true, false, false],
    ["failed", true, false, false],
    ["partial_success", true, false, false],
    ["awaiting_approval", false, false, false],
    ["pending_review", false, false, false],
    ["queued", false, false, true],
  ] as const) {
    test(`${status}/${done}`, async () => {
      const calls: string[] = []
      const updates: string[] = []
      let reads = 0
      const server = Bun.serve({
        hostname: "127.0.0.1", port: 0,
        fetch(request) {
          const path = new URL(request.url).pathname
          calls.push(`${request.method} ${path}`)
          if (request.method === "POST" && path === "/api/cli/send") {
            return Response.json({ taskId, status: "queued" }, { status: 202 })
          }
          if (request.method !== "GET" || path !== "/api/cli/tasks/fixture%2Flegacy-status") {
            return new Response(null, { status: 404 })
          }
          return Response.json(++reads === 1 ? { taskId, status, done } :
            { taskId, status: "completed", done: true })
        },
      })
      try {
        const pending = runSendMessage("fixture", {
          serverUrl: server.url.origin, timeoutMs: 2_000, pollMs: 1,
          onStatus: snapshot => updates.push(snapshot.status),
        })
        if (invalid) {
          await expect(pending).rejects.toMatchObject({
            name: "CliTaskTrackingError", taskId,
            cause: expect.objectContaining({ message: "Invalid poll response: done flag contradicts legacy task status" }),
          })
          expect(updates).toEqual([])
        } else {
          expect((await pending).result).toEqual({
            taskId, status: keepPolling ? "completed" : status, done: keepPolling || done,
          })
          expect(updates).toEqual(keepPolling ? [status, "completed"] : [status])
        }
        const get = "GET /api/cli/tasks/fixture%2Flegacy-status"
        expect(calls).toEqual(keepPolling ? ["POST /api/cli/send", get, get] : ["POST /api/cli/send", get])
      } finally {
        server.stop(true)
      }
    })
  }
})

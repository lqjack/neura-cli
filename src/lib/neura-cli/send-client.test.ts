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

  for (const acknowledge of [true, false]) {
    test(acknowledge ? "keeps acknowledged ID when first poll fails" : "does not invent an ID when the acknowledgement is missing", async () => {
      const calls: string[] = []
      const server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch(request) {
          const path = new URL(request.url).pathname
          calls.push(`${request.method} ${path}`)
          if (request.method === "POST" && path === "/api/cli/send") {
            return Response.json(acknowledge ? { taskId, status: "queued" } : { status: "queued" }, { status: 202 })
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
        if (acknowledge) {
          expect(failure).toMatchObject({ name: "CliTaskTrackingError", taskId })
          expect((failure as Error).message).toContain(taskId)
          expect((failure as Error).cause).toBeInstanceOf(Error)
          expect(calls).toEqual(["POST /api/cli/send", "GET /api/cli/tasks/fixture%2Ftask-one"])
        } else {
          expect(failure).not.toHaveProperty("taskId")
          expect(calls).toEqual(["POST /api/cli/send"])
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
        await expect(tracked).rejects.toThrow("task fixture/deadline timed out after 350ms")
        expect(performance.now() - started).toBeLessThan(1_000)
        expect(calls).toEqual(["POST /api/cli/send", "GET /api/cli/tasks/fixture%2Fdeadline"])
      } finally {
        server.stop(true)
      }
    })
  }
})

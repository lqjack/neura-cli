import { deskFetch, resolveNeuraServerUrl } from "@/lib/neura-cli/desk-client"
import { validateCollabTaskAiOutput } from "@/lib/ai/mock-guard"

export type CliDeliveryRepoSummary = {
  slug: string
  remoteUrl?: string
  provider?: string
  workspacePath?: string
  orchestrationPlugin?: string
  connectors?: Array<{ id: string; label: string; status: string; required?: boolean }>
}

export type CliSendResult = {
  taskId: string
  status: string
  message?: string
  deskPath?: string
  deliveryRepo?: CliDeliveryRepoSummary
  intent?: {
    summary: string
    domain: string
    scenarioId: string
    pluginSlug: string | null
    confidence: string
  }
  workflow?: { name: string; skills: string[]; steps: string[] }
  workflowDispatch?: unknown
  reviewGate?: string
  collabAgentPlan?: {
    reportTitle: string
    agents: Array<{
      agentId: string
      agentName: string
      taskType: string
      skills: string[]
    }>
  }
  reused?: boolean
  similarCase?: { score: number; source: string; matchedTopic: string }
  finalReport?: string | null
}

export type CliTaskPollResult = {
  taskId: string
  status: string
  done: boolean
  currentStep?: number
  finalReport?: string | null
  errorMessage?: string | null
  agentOutputs?: unknown
  deskPath?: string
}

export class CliInvalidSendResponseError extends Error {
  constructor() {
    super("Invalid send response: expected nonempty task ID")
    this.name = "CliInvalidSendResponseError"
  }
}

export async function sendMessage(
  message: string,
  opts: {
    serverUrl?: string
    useRunner?: boolean
    runnerId?: string
    workDir?: string
    /** owner/repo → githubRepo on POST /api/cli/send */
    githubRepo?: string
    pluginSlug?: string
    /** Persist repo + clonePath to delivery_repo_config after ensure (default when --repo) */
    saveRepo?: boolean
    /** Clone/pull before send (uses ~/.neura/.workspace when --repo set) */
    ensureRepo?: boolean
    onProgress?: (line: string) => void
    useGitHubActions?: boolean
    waitForGitHubActions?: boolean
    openGitHubPr?: boolean
    openGitLabMr?: boolean
    enrich?: boolean
    forceRun?: boolean
    noCache?: boolean
    workflowFailed?: boolean
    metricActuals?: Record<string, number>
    notifyChannel?: boolean
  } = {},
): Promise<CliSendResult> {
  let workDir = opts.workDir
  let githubRepo = opts.githubRepo?.trim()
  const { resolveCliWorkspacePluginSlug } = await import("./repo-constants")
  const workspacePlugin = resolveCliWorkspacePluginSlug({
    pluginFlag: opts.pluginSlug,
    githubRepo,
  })

  if (opts.ensureRepo && githubRepo) {
    const { ensurePluginRepoWorkspace, parseCliRepoSlug, saveCliDeliveryRepo } = await import(
      "./repo-workspace"
    )
    const parsed = parseCliRepoSlug(githubRepo)
    if (!parsed) throw new Error(`Invalid --repo: ${githubRepo}`)
    const ws = await ensurePluginRepoWorkspace(githubRepo, {
      pluginSlug: workspacePlugin,
      workspacePath: workDir,
      token: process.env.GITHUB_TOKEN,
      onProgress: opts.onProgress,
    })
    workDir = ws.workspacePath
    githubRepo = ws.slug
    opts.onProgress?.(`[send] githubRepo=${githubRepo} workDir=${workDir}`)
    if (opts.saveRepo !== false) {
      const saved = await saveCliDeliveryRepo(
        {
          repo: githubRepo,
          clonePath: workDir,
          pluginSlug: workspacePlugin ?? undefined,
          ...(process.env.GITHUB_TOKEN ? { repoToken: process.env.GITHUB_TOKEN } : {}),
        },
        { serverUrl: opts.serverUrl },
      )
      if (!saved.ok) {
        opts.onProgress?.(`[send] warn: could not save delivery repo — ${saved.error ?? "unknown"}`)
      } else {
        opts.onProgress?.(`[send] delivery repo saved → ${workDir}`)
      }
    }
  }

  const sendTimeoutMs =
    Number(process.env.NEURA_SEND_TIMEOUT ?? "600") * 1000 || 600_000
  const r = await deskFetch<CliSendResult>("/api/cli/send", {
    method: "POST",
    serverUrl: opts.serverUrl,
    signal: AbortSignal.timeout(sendTimeoutMs),
    body: JSON.stringify({
      message,
      useRunner: opts.useRunner,
      runnerId: opts.runnerId,
      workDir,
      githubRepo,
      useGitHubActions: opts.useGitHubActions,
      waitForGitHubActions: opts.waitForGitHubActions,
      openGitHubPr: opts.openGitHubPr,
      openGitLabMr: opts.openGitLabMr,
      notifyChannel: opts.notifyChannel,
      enrich: opts.enrich,
      forceRun: opts.forceRun,
      noCache: opts.noCache,
      workflowFailed: opts.workflowFailed,
      metricActuals: opts.metricActuals,
    }),
  })
  if (!r.ok) {
    throw new Error(r.error ?? `send failed HTTP ${r.status}`)
  }
  if (typeof r.data?.taskId !== "string" || !r.data.taskId.trim()) {
    throw new CliInvalidSendResponseError()
  }
  return r.data
}

export async function pollCliTask(
  taskId: string,
  opts: { serverUrl?: string; signal?: AbortSignal } = {},
): Promise<CliTaskPollResult> {
  const r = await deskFetch<CliTaskPollResult>(`/api/cli/tasks/${encodeURIComponent(taskId)}`, {
    serverUrl: opts.serverUrl,
    signal: opts.signal,
  })
  if (!r.ok || !r.data) {
    throw new Error(r.error ?? `poll failed HTTP ${r.status}`)
  }
  if (r.status !== 200) {
    throw new Error(`Invalid poll response: expected HTTP 200 (received ${r.status})`)
  }
  if (typeof r.data.done !== "boolean") {
    throw new Error("Invalid poll response: expected boolean done flag")
  }
  if (typeof r.data.taskId !== "string" || !r.data.taskId.trim()) {
    throw new Error("Invalid poll response: expected nonempty task ID")
  }
  if (r.data.taskId !== taskId) {
    throw new Error("Invalid poll response: task ID does not match the acknowledged task")
  }
  if (typeof r.data.status !== "string" || !r.data.status.trim()) {
    throw new Error("Invalid poll response: expected nonempty status")
  }
  // This endpoint uses the legacy Desk protocol, not canonical Queue states.
  const terminal = r.data.status === "completed" ||
    r.data.status === "failed" || r.data.status === "partial_success"
  if (r.data.done !== terminal) {
    throw new Error("Invalid poll response: done flag contradicts legacy task status")
  }
  for (const field of ["finalReport", "errorMessage"] as const) {
    if (r.data[field] != null && typeof r.data[field] !== "string") {
      throw new Error(`Invalid poll response: expected ${field} to be a string or null`)
    }
  }
  return r.data
}

/** A task was acknowledged; only subsequent tracking failed. */
export class CliTaskTrackingError extends Error {
  constructor(readonly taskId: string, cause: unknown) {
    const detail = cause instanceof Error ? cause.message : String(cause)
    super(`Task ${JSON.stringify(taskId)} was acknowledged, but its status could not be read: ${detail}`, { cause })
    this.name = "CliTaskTrackingError"
  }
}

export async function runSendMessage(
  message: string,
  opts: {
    serverUrl?: string
    pollMs?: number
    timeoutMs?: number
    useRunner?: boolean
    runnerId?: string
    workDir?: string
    githubRepo?: string
    ensureRepo?: boolean
    onProgress?: (line: string) => void
    useGitHubActions?: boolean
    waitForGitHubActions?: boolean
    openGitHubPr?: boolean
    openGitLabMr?: boolean
    enrich?: boolean
    forceRun?: boolean
    noCache?: boolean
    workflowFailed?: boolean
    metricActuals?: Record<string, number>
    notifyChannel?: boolean
    onStatus?: (s: CliTaskPollResult) => void
  } = {},
): Promise<{ submit: CliSendResult; result: CliTaskPollResult }> {
  const submit = await sendMessage(message, opts)
  const pollMs = opts.pollMs ?? 2000
  const timeoutMs = opts.timeoutMs ?? 600_000
  const deadline = performance.now() + timeoutMs

  for (;;) {
    const remaining = deadline - performance.now()
    if (!(remaining > 0)) break
    // Preserve the shorter per-read timeout used by deskFetch.
    const pollTimeoutCapMs = 120_000
    let pollSignal: AbortSignal | undefined
    let snap: CliTaskPollResult
    try {
      pollSignal = AbortSignal.timeout(Math.min(pollTimeoutCapMs, Math.ceil(remaining)))
      snap = await pollCliTask(submit.taskId, { ...opts, signal: pollSignal })
    } catch (cause) {
      // When this timer carries the overall deadline, an abort also counts
      // if the monotonic clock sample still rounds just below the deadline.
      if (performance.now() >= deadline || (remaining <= pollTimeoutCapMs && pollSignal?.aborted)) break
      throw new CliTaskTrackingError(submit.taskId, cause)
    }
    if (performance.now() >= deadline) break
    opts.onStatus?.(snap)
    if (snap.done) return { submit, result: snap }
    if (snap.status === "pending_review" || snap.status === "awaiting_approval") {
      return { submit, result: snap }
    }
    const waitBudget = deadline - performance.now()
    const delay = Math.min(pollMs, waitBudget)
    if (delay > 0) await new Promise((r) => setTimeout(r, Math.ceil(delay)))
    if (waitBudget <= pollMs) break
  }

  throw new CliTaskTrackingError(submit.taskId, new Error(
    `tracking timed out after ${timeoutMs}ms; check the existing task before resubmitting`,
  ))
}

export function describeTaskResult(result: CliTaskPollResult): { text: string; rejected: boolean } {
  const validated = validateCollabTaskAiOutput({
    status: result.status,
    finalReport: result.finalReport,
    errorMessage: result.errorMessage,
    agentOutputs: result.agentOutputs,
  })
  if (!validated.ok) {
    return {
      text: validated.reason.startsWith("(") ? validated.reason : `ERROR: ${validated.reason}`,
      rejected: validated.kind === "rejected",
    }
  }
  return { text: validated.text, rejected: false }
}

export function formatTaskResult(result: CliTaskPollResult): string {
  return describeTaskResult(result).text
}

export { resolveNeuraServerUrl }

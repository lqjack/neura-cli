import { deskFetch } from "@/lib/neura-cli/desk-client"

export type CollabActionResponse = {
  ok: boolean
  status?: string
  action?: string
  connectorId?: string
  mcpServerId?: string
  mcpServerName?: string
  mode?: string
  result?: unknown
  error?: string
}

export async function runCollabTaskAction(input: {
  taskId: string
  action: string
  connectorId?: string
  payload?: Record<string, unknown>
  serverUrl?: string
}): Promise<{ ok: boolean; status: number; data: CollabActionResponse | null; error?: string }> {
  // Bind the result to the exact action/connector values dispatched, even
  // if the caller mutates its input object while the request is in flight.
  const action = input.action
  const connectorId = input.connectorId
  const expectedAction = typeof action === "string" ? action.trim() : ""
  const response = await deskFetch<CollabActionResponse>(`/api/collab/${encodeURIComponent(input.taskId)}/actions`, {
    method: "POST",
    serverUrl: input.serverUrl,
    body: JSON.stringify({
      action,
      connectorId,
      payload: input.payload,
    }),
  })
  if (!response.ok) return response

  // This action endpoint is synchronous: HTTP success is not a completion
  // receipt. Preserve the raw server body and HTTP status, but only mark the
  // requested action complete when its explicit receipt matches.
  const body: unknown = response.data
  if (body && typeof body === "object" && !Array.isArray(body)) {
    const receipt = body as Record<string, unknown>
    const has = (key: string) => Object.prototype.hasOwnProperty.call(receipt, key)
    const matchingAction = expectedAction !== "" && has("action") && receipt.action === expectedAction
    // The current route echoes the supplied raw connectorId, or omits the
    // property when none was supplied. Do not normalize or infer a connector.
    const matchingConnector = connectorId === undefined
      ? !has("connectorId")
      : typeof connectorId === "string" && has("connectorId") && receipt.connectorId === connectorId
    if (
      response.status === 200 &&
      has("ok") && receipt.ok === true &&
      has("status") && receipt.status === "completed" &&
      matchingAction && matchingConnector &&
      (!has("error") || (typeof receipt.error === "string" && !receipt.error.trim()))
    ) {
      return response
    }
    if (
      has("ok") && receipt.ok === false &&
      (!has("action") || matchingAction) &&
      (!has("connectorId") || matchingConnector) &&
      (!has("status") || (typeof receipt.status === "string" && receipt.status !== "completed"))
    ) {
      const error = typeof receipt.error === "string" ? receipt.error.trim() : ""
      return { ...response, ok: false, error: error || "Server reported that the action failed." }
    }
  }

  return {
    ...response,
    ok: false,
    error: "Action result was not confirmed by a matching completion receipt. Check the task before retrying.",
  }
}

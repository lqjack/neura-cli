import { describe, test } from "bun:test"
import assert from "node:assert/strict"
import { formatConnectorLines } from "./repo-workspace"

describe("server connector readout", () => {
  test("preserves explicit required and optional flags", () => {
    assert.deepEqual(formatConnectorLines([
      { id: "required", label: "Required", status: "pending", required: true },
      { id: "optional", label: "Optional", status: "connected", required: false },
    ]), [
      "  ○ required (Required) — pending [required]",
      "  ✓ optional (Optional) — connected [optional]",
    ])
  })
  for (const [name, required] of [
    ["omitted", undefined], ["null", null], ["string false", "false"],
    ["string true", "true"], ["numeric zero", 0], ["object", {}],
  ]) {
    test("does not invent a requirement when its flag is " + name, () => {
      assert.deepEqual(formatConnectorLines([
        { id: "synthetic", label: "Synthetic", status: "pending", required: required as unknown as boolean | undefined },
      ]), ["  ○ synthetic (Synthetic) — pending [requirement not reported]"])
    })
  }
})

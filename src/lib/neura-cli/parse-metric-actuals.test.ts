import { describe, expect, test } from "bun:test"
import { parseMetricActuals } from "./parse-metric-actuals"

describe("CLI metric actuals", () => {
  test("preserves an omitted metric and explicit zero", () => {
    expect(parseMetricActuals({ json: true })).toEqual({})
    expect(parseMetricActuals({ metric: "cost=0" })).toEqual({ cost: 0 })
    expect(parseMetricActuals({ "metric-cost": " 0 " })).toEqual({ cost: 0 })
  })

  test("preserves finite non-empty values and existing combined flag precedence", () => {
    expect(parseMetricActuals({
      "metric-delta": "3",
      "metric-duration": " 2.5 ",
      metric: "cost=0,delta=-1.25,rate=1e2",
    })).toEqual({ delta: -1.25, duration: 2.5, cost: 0, rate: 100 })
  })

  for (const [label, flags] of Object.entries<Record<string, string | boolean>>({
    "empty assignment": { metric: "cost=" },
    "whitespace assignment": { metric: "cost=  " },
    "missing assignment": { metric: "cost" },
    "blank combined flag": { metric: " " },
    "bare combined flag": { metric: true },
    "blank separate flag": { "metric-cost": "" },
    "whitespace separate flag": { "metric-cost": "  " },
    "bare separate flag": { "metric-cost": true },
    "mixed valid and blank": { metric: "duration=2,cost=" },
    "blank overridden by valid": { "metric-cost": " ", metric: "cost=0" },
  })) {
    test(`rejects ${label} rather than reporting a zero`, () => {
      expect(() => parseMetricActuals(flags)).toThrow("requires a numeric value")
    })
  }

  test("keeps existing non-finite non-empty and nameless handling", () => {
    expect(parseMetricActuals({ "metric-": "0", metric: "a=Infinity,b=not-number,=0,c=0" })).toEqual({ c: 0 })
  })
})

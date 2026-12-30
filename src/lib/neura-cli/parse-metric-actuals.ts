/** Parse CLI-reported metric values without treating missing text as a measured zero. */
export function parseMetricActuals(flags: Record<string, string | boolean>): Record<string, number> {
  const metricActuals: Record<string, number> = {}
  const requireValue = (name: string, value: string | boolean | undefined): string => {
    if (typeof value !== "string" || !value.trim()) {
      throw new Error(`Metric ${JSON.stringify(name)} requires a numeric value (use 0 for zero).`)
    }
    return value
  }

  for (const [key, value] of Object.entries(flags)) {
    if (key.startsWith("metric-")) {
      const name = key.slice("metric-".length)
      if (!name) continue
      const n = Number(requireValue(name, value))
      // Preserve the legacy numeric conversion for non-empty input.
      if (Number.isFinite(n)) metricActuals[name] = n
    }
  }
  if (flags.metric !== undefined) {
    const metricFlag = requireValue("--metric", flags.metric)
    for (const part of metricFlag.split(",")) {
      const [name, value] = part.split("=").map((s) => s.trim())
      if (!name) continue
      const n = Number(requireValue(name, value))
      if (Number.isFinite(n)) metricActuals[name] = n
    }
  }
  return metricActuals
}

#!/usr/bin/env bun
// Keep informational commands free of config and integration imports.
if (process.argv.length === 3 && ["help", "--help", "-h"].includes(process.argv[2] ?? "")) {
  const { printHelp } = await import("./cli-help")
  printHelp()
} else if (process.argv.length === 3 && process.argv[2] === "--version") {
  const { readFile } = await import("node:fs/promises")
  const { version } = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"))
  if (typeof version !== "string" || !version) throw new Error("NeuraCLI package version is missing")
  console.log(version)
} else {
  await import("./cli-full")
}

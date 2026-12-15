const fs = require("node:fs");
const {spawnSync} = require("node:child_process");
const {createHash} = require("node:crypto");
const {performance} = require("node:perf_hooks");
const reference = fs.readFileSync("/tmp/bench/help.txt");
const cases = {
  musl: ["/tmp/bench/musl", "help"],
  gnu: ["/tmp/bench/gnu", "help"],
  npm: ["/tmp/installed/.bin/neura", "help"],
  bun: ["/tmp/runtime/bun", "/tmp/installed/@neuradesk/cli/src/cli.ts", "help"],
};
const [seedText, cpu, receiptFlag, ...extraArgs] = process.argv.slice(2);
if (extraArgs.length || (receiptFlag !== undefined && receiptFlag !== "--include-input-receipt")) {
  throw new Error("usage: benchmark-bookworm.cjs SEED CPU [--include-input-receipt]");
}
const initialSeed = Number(seedText);
if (!/^\d+$/.test(seedText ?? "") || !Number.isInteger(initialSeed) || initialSeed > 0xffffffff) {
  throw new Error("seed must be an unsigned 32-bit decimal integer");
}
if (!/^\d+$/.test(cpu ?? "") || !Number.isSafeInteger(Number(cpu))) {
  throw new Error("CPU must identify one logical CPU");
}
let seed = initialSeed;
const env = {HOME:"/tmp/home",USERPROFILE:"/tmp/home",PATH:"/tmp/runtime:/usr/bin:/bin",LC_ALL:"C",TZ:"UTC"};
const checkVersion = (exe, args) => {
  const r = spawnSync(exe, args, {env, cwd:"/tmp/work", encoding:"utf8",timeout:5000});
  if (r.status !== 0 || r.stderr) throw new Error(String(r.error ?? r.stderr));
  return r.stdout.trim();
};
const versions = {node:process.version,bun:checkVersion("/tmp/runtime/bun",["--version"]),glibc:checkVersion("/usr/bin/getconf",["GNU_LIBC_VERSION"])};
const uniq = fs.readFileSync("/proc/self/status","utf8").match(/^Cpus_allowed_list:\s*(\S+)/m)?.[1];
if (versions.node !== "v24.22.3" || versions.bun !== "1.3.5" || versions.glibc !== "glibc 2.36" || uniq !== cpu) throw new Error("unexpected runtime or affinity");
const fileSha = p => createHash("sha256").update(fs.readFileSync(p)).digest("hex");
const cli = "/tmp/installed/@neuradesk/cli";
const node = env.PATH.split(":")[0] + "/node";
const readLaunch = () => {
  if (!fs.lstatSync(cases.npm[0]).isSymbolicLink()) {
    throw new Error("installed launcher must be the npm .bin symlink");
  }
  const launcher = fs.realpathSync(cases.npm[0]);
  if (launcher !== fs.realpathSync(cli + "/bin/neura.js") || !fs.statSync(launcher).isFile()) {
    throw new Error("installed launcher does not resolve to the staged package");
  }
  const nodeFile = fs.realpathSync(node);
  if (fs.realpathSync(process.execPath) !== nodeFile || !fs.statSync(nodeFile).isFile()) {
    throw new Error("measurement node is not the staged wrapper runtime");
  }
  try { fs.accessSync(launcher, fs.constants.X_OK); }
  catch { throw new Error("installed launcher is not executable"); }
  try { fs.accessSync(nodeFile, fs.constants.X_OK); }
  catch { throw new Error("measurement node is not executable"); }
  if (fs.readFileSync(launcher, "utf8").split(/\r?\n/, 1)[0] !== "#!/usr/bin/env node") {
    throw new Error("installed launcher must use the pinned PATH Node shebang");
  }
  return {link: fs.readlinkSync(cases.npm[0]), launcher, nodeFile};
};
const launch = readLaunch();
const readInputs = ({launcher, nodeFile}) => {
  const paths = {
    harness: __filename,
    node: nodeFile,
    bun: cases.bun[0],
    gnu: cases.gnu[0],
    musl: cases.musl[0],
    npm_launcher: launcher,
    package_manifest: cli + "/package.json",
    typescript_config: cli + "/tsconfig.json",
    cli_entry: cases.bun[1],
    cli_help: cli + "/src/cli-help.ts",
    branding: cli + "/src/lib/neura/branding.ts",
    help_snapshot: "/tmp/bench/help.txt",
  };
  return Object.fromEntries(Object.entries(paths).map(([name, path]) => {
    if (!fs.statSync(path).isFile()) throw new Error("missing regular input: " + name);
    return [name, fileSha(path)];
  }));
};
const measuredInputs = receiptFlag ? readInputs(launch) : null;
const referenceSha = createHash("sha256").update(reference).digest("hex");
if (measuredInputs && measuredInputs.help_snapshot !== referenceSha) {
  throw new Error("help snapshot changed before measurement");
}

const samples = Object.fromEntries(Object.keys(cases).map(k => [k,[]]));
for (let round = 0; round < 115; round++) {
  const order = Object.keys(cases);
  for (let i = order.length-1; i > 0; i--) {
    seed = (Math.imul(seed,1664525)+1013904223) >>> 0;
    const j = Math.floor(seed / 4294967296 * (i+1));
    [order[i],order[j]] = [order[j],order[i]];
  }
  for (const name of order) {
    const [exe,...args] = cases[name], start = performance.now();
    const p = spawnSync(exe,args,{env,cwd:"/tmp/work",timeout:10000});
    const ms = performance.now()-start;
    if (p.status !== 0 || p.signal || p.error || p.stderr.length || !p.stdout.equals(reference)) throw new Error(name+" invalid help");
    if (round >= 15) samples[name].push(ms);
  }
}
const stats = Object.fromEntries(Object.entries(samples).map(([name,v])=>{
  const s=v.slice().sort((a,b)=>a-b);
  return [name,{p50:(s[49]+s[50])/2,p95:s[94],n:s.length}];
}));
const finalLaunch = readLaunch();
if (JSON.stringify(finalLaunch) !== JSON.stringify(launch)) {
  throw new Error("installed entry changed during measurement");
}
if (measuredInputs && JSON.stringify(measuredInputs) !== JSON.stringify(readInputs(finalLaunch))) {
  throw new Error("benchmark input changed during measurement");
}
if (!measuredInputs && fileSha("/tmp/bench/help.txt") !== referenceSha) {
  throw new Error("help snapshot changed during measurement");
}
console.log(JSON.stringify({cpu,seed:initialSeed,versions,helpBytes:reference.length,
  helpSha:referenceSha,stats,samples,
  ...(measuredInputs ? {measuredInputSha256:measuredInputs} : {}),
}));

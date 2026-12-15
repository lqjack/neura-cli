// Tests stage real files; process durations are synthetic, never benchmarks.
const assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path"),os=require("node:os");
const vm=require("node:vm"),crypto=require("node:crypto"),{test}=require("node:test");
const candidate=fs.readFileSync(path.join(__dirname,"benchmark-bookworm.cjs"),"utf8");
function exercise(code,mode,flag=true,seed='856',cpu='2',affinity='2') {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"neura-bookworm-"));
  const f=p=>p.startsWith(root+"/")?p:path.join(root,p);
  const cli="/tmp/installed/@neuradesk/cli";
  const tsconfig=cli+"/tsconfig.json";
  const writeConfig=target=>fs.writeFileSync(f(tsconfig),JSON.stringify({compilerOptions:{target}}));
  const files=["/tmp/bench/help.txt","/tmp/bench/gnu","/tmp/bench/musl","/tmp/runtime/node","/tmp/runtime/bun",cli+"/bin/neura.js",cli+"/package.json",cli+"/src/cli.ts",cli+"/src/cli-help.ts",cli+"/src/lib/neura/branding.ts", "/bench.cjs", "/node-other"];
  for(const p of files){fs.mkdirSync(path.dirname(f(p)),{recursive:true});fs.writeFileSync(f(p),p==="/tmp/bench/help.txt"?"fixture help\n":p==="/bench.cjs"?code:p)}
  if(mode!=="missing-tsconfig")writeConfig(mode==="different-tsconfig"?"ES2023":"ES2022");
  const launcher = f(cli+"/bin/neura.js"), node = f("/tmp/runtime/node");
  fs.writeFileSync(launcher, mode==="shell-launcher"?"#!/bin/sh\n# identical fixture output\n":"#!/usr/bin/env node\n// fixture launcher\n");
  if(mode!=="not-executable")fs.chmodSync(launcher,0o700);
  fs.chmodSync(node,0o700);
  fs.mkdirSync(f("/tmp/installed/.bin"),{recursive:true});
  fs.symlinkSync(mode==="wrong-link"?f("/node-other"):f(cli+"/bin/neura.js"),f("/tmp/installed/.bin/neura"));
  const fileAdapter={
    readFileSync(p,...r) {if(p==="/proc/self/status")return "Cpus_allowed_list: "+affinity+"\n"; return fs.readFileSync(f(p),...r)},
    realpathSync(p){return fs.realpathSync(f(p))},statSync(p){return fs.statSync(f(p))},
    lstatSync(p){return fs.lstatSync(f(p))},readlinkSync(p){return fs.readlinkSync(f(p))},
    accessSync(p,mode){return fs.accessSync(f(p),mode)},constants:fs.constants,
  };
  const records=[];let calls=0,clock=0;
  const spawnSync=(exe,args)=>{
    if(args[0]==="--version")return {stdout:"1.3.5",stderr:"",status:0};
    if(args[0]==="GNU_LIBC_VERSION")return {stdout:"glibc 2.36",stderr:"",status:0};
    calls++;
    if(calls===460 && mode==="late-permission-loss")fs.chmodSync(launcher,0o600);
    if(calls===460 && mode==="late-node-permission-loss")fs.chmodSync(node,0o600);
    if(calls===460 && mode==="late-link-rewrite"){
      const link=f("/tmp/installed/.bin/neura");fs.unlinkSync(link);
      fs.symlinkSync("../@neuradesk/cli/bin/neura.js",link);
    }
    if(calls===300 && mode==="change")fs.appendFileSync(f("/tmp/bench/musl")," changed");
    if(calls===300 && mode==="changed-help")fs.writeFileSync(f("/tmp/bench/help.txt"),"changed fixture help");
    if(calls===300 && mode==="changed-tsconfig")writeConfig("ES2023");
    return {stdout:Buffer.from("fixture help\n"),stderr:Buffer.alloc(0),status:0,signal:null};
  };
  let error;
  try { vm.runInNewContext(code,{__filename:"/bench.cjs",process:{execPath:mode==="wrong-node"?"/node-other":"/tmp/runtime/node",version:"v24.22.3",
    argv:["/tmp/runtime/node","/bench.cjs",seed,cpu,...(flag?["--include-input-receipt"]:[])]},
    console:{log:x=>records.push(JSON.parse(x))},require(x){return ({"node:fs":fileAdapter,"node:child_process":{spawnSync},"node:crypto":crypto,"node:perf_hooks":{performance:{now:()=>++clock}}})[x]}});
  }catch(e){error=e.message}
  fs.rmSync(root,{recursive:true,force:true});
  return {records,calls,error};
}
test("legacy output keeps its fields and has no receipt without the flag",()=>{
  const r=exercise(candidate,"stable",false);
  assert.equal(r.error,undefined);assert.equal(r.calls,460);
  assert.deepEqual(Object.keys(r.records[0]),["cpu","seed","versions","helpBytes","helpSha","stats","samples"]);
})
test("opt-in binds staged input digests and retains measured sample counts",()=>{
  const r=exercise(candidate,"stable");assert.equal(r.error,undefined);assert.equal(r.calls,460);
  const report=r.records[0];assert.equal(Object.keys(report.measuredInputSha256).length,12);
  assert.equal(report.helpSha,report.measuredInputSha256.help_snapshot);
  for(const [key,values] of Object.entries(report.samples)){assert.equal(values.length,100);assert.equal(report.stats[key].n,100)}
})
test("wrong launcher and node are rejected before measurement",()=>{
  for(const [mode,msg] of [["wrong-link","installed launcher"],["wrong-node","measurement node"]]){
    const r=exercise(candidate,mode);assert.equal(r.calls,0);assert.equal(r.records.length,0);assert.match(r.error,new RegExp(msg));
  }
})
test("changed binary or snapshot suppresses report",()=>{
  for(const mode of ["change","changed-help"]){const r=exercise(candidate,mode);assert.equal(r.calls,460);assert.equal(r.records.length,0);assert.match(r.error,/benchmark input changed/)}
})

test("invalid seed and multi-CPU inputs are refused before help measurement",()=>{
  const badSeeds=["","-1","1.5","1e3","0x20","4294967296","not-a-number"," 856 "];
  const checks=badSeeds.map(seed=>({seed,cpu:"2",affinity:"2",reason:/unsigned 32-bit decimal integer/}));
  for (const cpu of ["2,3","2-3"]) checks.push({seed:"856",cpu,affinity:cpu,reason:/one logical CPU/});
  const accepted=[];
  for (const {seed,cpu,affinity,reason} of checks) {
    const result=exercise(candidate,"stable",true,seed,cpu,affinity);
    if (result.calls!==0 || result.records.length!==0 || !reason.test(result.error??"")) accepted.push({seed,cpu});
  }
  assert.deepEqual(accepted,[]);
})
test("both legal uint32 endpoints remain replayable",()=>{
  for (const seed of ["0","4294967295"]) {
    const result=exercise(candidate,"stable",true,seed,"19","19");
    assert.equal(result.error,undefined);
    assert.equal(result.calls,460);
    assert.equal(result.records[0].seed,Number(seed));
    assert.equal(result.records[0].cpu,"19");
  }
})

test("default report refuses drift in the exact help bytes it compared",()=>{
  const changed=exercise(candidate,"changed-help",false);
  assert.equal(changed.calls,460);
  assert.equal(changed.records.length,0);
  assert.match(changed.error,/help snapshot changed during measurement/);
  const stable=exercise(candidate,"stable",false);
  assert.equal(stable.error,undefined);
  assert.equal(stable.records[0].helpBytes,Buffer.byteLength("fixture help\n"));
  assert.equal(stable.records[0].helpSha,crypto.createHash("sha256").update("fixture help\n").digest("hex"));
});

test("both reports require the same staged Node launcher throughout",()=>{
  const slipped=[];
  for(const flag of [false,true]) {
    for(const [mode,expectedCalls,reason] of [
      ["wrong-link",0,/installed launcher/],
      ["wrong-node",0,/measurement node/],
      ["shell-launcher",0,/Node shebang/],
      ["not-executable",0,/launcher is not executable/],
      ["late-permission-loss",460,/launcher is not executable/],
      ["late-node-permission-loss",460,/measurement node is not executable/],
      ["late-link-rewrite",460,/installed entry changed/],
    ]) {
      const r=exercise(candidate,mode,flag);
      if(r.calls!==expectedCalls || r.records.length!==0 || !reason.test(r.error??""))slipped.push({flag,mode,calls:r.calls,reports:r.records.length,error:r.error});
    }
  }
  assert.deepEqual(slipped,[]);
});

test("opt-in compares identical help with different staged TypeScript configs",()=>{
  const stable=exercise(candidate,"stable"),different=exercise(candidate,"different-tsconfig");
  assert.equal(stable.error,undefined);assert.equal(different.error,undefined);
  const first=stable.records[0],second=different.records[0];
  assert.equal(first.helpSha,second.helpSha);assert.deepEqual(first.samples,second.samples);
  for(const [report,target] of [[first,"ES2022"],[second,"ES2023"]]) {
    const expected=crypto.createHash("sha256").update(JSON.stringify({compilerOptions:{target}})).digest("hex");
    assert.equal(report.measuredInputSha256.typescript_config,expected);
  }
  assert.notEqual(first.measuredInputSha256.typescript_config,second.measuredInputSha256.typescript_config);
});
test("opt-in requires the staged TypeScript config before sampling",()=>{
  const r=exercise(candidate,"missing-tsconfig");
  assert.equal(r.calls,0);assert.equal(r.records.length,0);
  assert.match(r.error,/(?:missing regular input: typescript_config|ENOENT:.*tsconfig\.json)/);
  const legacy=exercise(candidate,"missing-tsconfig",false);
  assert.equal(legacy.calls,460);assert.equal(legacy.error,undefined);
  assert.equal(legacy.records[0].measuredInputSha256,undefined);
});
test("opt-in emits no receipt after staged TypeScript config drift",()=>{
  const r=exercise(candidate,"changed-tsconfig");
  assert.equal(r.calls,460);assert.equal(r.records.length,0);
  assert.match(r.error,/benchmark input changed/);
});

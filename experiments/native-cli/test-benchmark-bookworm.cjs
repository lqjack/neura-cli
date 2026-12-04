// Tests stage real files; process durations are synthetic, never benchmarks.
const assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path"),os=require("node:os");
const vm=require("node:vm"),crypto=require("node:crypto"),{test}=require("node:test");
const candidate=fs.readFileSync(path.join(__dirname,"benchmark-bookworm.cjs"),"utf8");
function exercise(code,mode,flag=true) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"neura-bookworm-"));
  const f=p=>p.startsWith(root+"/")?p:path.join(root,p);
  const cli="/tmp/installed/@neuradesk/cli";
  const files=["/tmp/bench/help.txt","/tmp/bench/gnu","/tmp/bench/musl","/tmp/runtime/node","/tmp/runtime/bun",cli+"/bin/neura.js",cli+"/package.json",cli+"/src/cli.ts",cli+"/src/cli-help.ts",cli+"/src/lib/neura/branding.ts", "/bench.cjs", "/node-other"];
  for(const p of files){fs.mkdirSync(path.dirname(f(p)),{recursive:true});fs.writeFileSync(f(p),p==="/tmp/bench/help.txt"?"fixture help\n":p==="/bench.cjs"?code:p)}
  fs.mkdirSync(f("/tmp/installed/.bin"),{recursive:true});
  fs.symlinkSync(mode==="wrong-link"?f("/node-other"):f(cli+"/bin/neura.js"),f("/tmp/installed/.bin/neura"));
  const fileAdapter={
    readFileSync(p,...r) {if(p==="/proc/self/status")return "Cpus_allowed_list: 2\n"; return fs.readFileSync(f(p),...r)},
    realpathSync(p){return fs.realpathSync(f(p))},statSync(p){return fs.statSync(f(p))},
  };
  const records=[];let calls=0,clock=0;
  const spawnSync=(exe,args)=>{
    if(args[0]==="--version")return {stdout:"1.3.5",stderr:"",status:0};
    if(args[0]==="GNU_LIBC_VERSION")return {stdout:"glibc 2.36",stderr:"",status:0};
    calls++;
    if(calls===300 && mode==="change")fs.appendFileSync(f("/tmp/bench/musl")," changed");
    if(calls===300 && mode==="changed-help")fs.writeFileSync(f("/tmp/bench/help.txt"),"changed fixture help");
    return {stdout:Buffer.from("fixture help\n"),stderr:Buffer.alloc(0),status:0,signal:null};
  };
  let error;
  try { vm.runInNewContext(code,{__filename:"/bench.cjs",process:{execPath:mode==="wrong-node"?"/node-other":"/tmp/runtime/node",version:"v24.22.3",
    argv:["/tmp/runtime/node","/bench.cjs","856","2",...(flag?["--include-input-receipt"]:[])]},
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
  const report=r.records[0];assert.equal(Object.keys(report.measuredInputSha256).length,11);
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

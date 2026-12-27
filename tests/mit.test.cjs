const test=require("node:test"),assert=require("node:assert/strict");
global.window=global;
require("../ui/foc4310.js");
const M=require("../ui/motor-analysis.js");
test("MIT status, channels, signed samples, gaps and phase boundaries",()=>{
  const h=Foc4310.GROUPS[12].channels;
  assert.deepEqual(h.map(c=>c[1]),["q_ref","q","v_ref","v","kp","kd","tau_ff","tau_req","iq_ref","iq","kt","mit_phase"]);
  const lines=["time_s,"+h.map(c=>c[0]+" ("+c[2]+")").join(",")];
  for(const [t,s] of [[0,2],[.001,3],[.002,3],[.003,4],[.020,3],[.032,3],[.033,5]])
    lines.push([t,-.1,.05,0,-2,.2,.01,0,-.01,-.1,-.09,.1,s].join(","));
  const data=M.csv(lines.join("\n"));
  assert.equal(data.group,12);
  assert.deepEqual(data.runs.map(r=>r.end),["到期","截断","保护"]);
  assert.equal(data.runs[0].speed,2);
  assert(Math.abs(data.runs[0].position-.15)<1e-6);
  assert.equal(data.runs[0].current,.09);
  assert.equal(data.runs[0].span,1);
});
test("MIT only accepts a complete 12-channel snapshot with a valid phase",()=>{
  const n=6,buf=new ArrayBuffer(8+56*n);
  new Uint32Array(buf,0,2).set([12,0]);
  assert.equal(M.snapshot(buf).runs.length,0);
  new Float32Array(buf,8+52*n,n).fill(9);
  assert.throws(()=>M.snapshot(buf),/阶段/);
});

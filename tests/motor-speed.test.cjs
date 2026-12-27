const test=require("node:test"),assert=require("node:assert/strict"),M=require("../ui/motor-analysis.js");
function segment(rpm,on){
  const c=Array.from({length:13},()=>new Float64Array(1500));
  for(let k=0;k<1500;k++){
    c[0][k]=k/1000;c[1][k]=rpm;c[9][k]=on;c[10][k]=3;c[11][k]=2;
    c[5][k]=rpm+(k===600?5:2);c[6][k]=rpm-(k===700?3:1);
  }
  return M.analyze(c,10);
}
test("sample peaks, original vs corrected feedback, file boundaries and pair direction",()=>{
  const list=[segment(400,0),segment(400,1),segment(-400,0),segment(-400,1)];
  const z=M.merge(list);
  assert.equal(z.steps.length,0);
  assert.equal(z.diagnosis[0].acc.peak,5);
  const a=z.diagnosis[3].acc;
  assert.equal(a.peak,3);assert.equal(a.min,-3);assert.equal(a.band,2);
  assert.equal(a.percent,.75);assert.equal(a.coverage,99.9);assert.ok(Math.abs(a.p999-1.002)<1e-6);
  assert.equal(M.compare(z.diagnosis,10,false).length,2);
  assert.equal(M.compare(z.diagnosis,10,true).length,2);
  assert.throws(()=>M.merge([list[0],{group:3}]));
});
test("model gives reference gains only, independent of command weighting",()=>{
  const d=M.design();
  assert.ok(d.kp>.003 && d.kp<.0033);
  assert.ok(Math.abs(d.ki/d.kp-.16/.003)<1e-9);
  assert.equal(M.design({beta:0}).kp,d.kp);
  assert.ok(d.bandwidth>50 && M.design({beta:0}).bandwidth<d.bandwidth);
  assert.throws(()=>M.design({inertia:0,kt:.2}));
  assert.throws(()=>M.design({target:280}));
  assert.equal(M.design({kt:1,inertia:.001}).gain,60/(2*Math.PI*.001));
});

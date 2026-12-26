const {test}=require("node:test");
const assert=require("node:assert/strict");
const M=require("../ui/motor-analysis.js");
const tau=2*Math.PI;
function capture(sign){
  const rows=Array.from({length:192},(_,i)=>{
    const d=i-32,cmd=d<0?0:sign;
    return [cmd,0,cmd,0,d<0?0:sign*Math.min(1,d/10),0,0,0];
  });
  return {rows,trigger:32,hz:20000};
}
test("current steps work in both directions and ignore inactive axis",()=>{
  for(const s of [1,-1]){
    const x=capture(s),m=M.trace(x,0);
    assert.ok(Math.abs(m.rise-.4)<1e-8);
    assert.equal(m.over,0);assert.equal(m.error,0);
    assert.equal(M.trace(x,1),null);
    x.rows[80][0]=2;
    assert.equal(M.trace(x,0),null);
  }
});
function log(sign=1,ref=true){
  const n=12000,c=Array.from({length:ref?14:13},()=>new Float64Array(n));
  for(let k=0;k<n;k++){
    const t=k/2000,a=sign*t*2*tau,ang=a-tau*Math.floor(a/tau),on=k>=6000;
    c[0][k]=t;c[1][k]=sign*120;c[2][k]=sign*120+2*Math.cos(2*a)+4*Math.sin(8*a)+(on?1:5)*Math.cos(24*a);
    c[3][k]=ang;c[6][k]=on?.02*Math.cos(24*a):0;c[7][k]=+on;c[8][k]=1;
    c[12][k]=Math.round(ang/tau*2097152)%2097152;
    if(ref)c[13][k]=a+.3-(.1*Math.cos(2*a)+.04*Math.sin(8*a))*tau/360;
  }
  return c;
}
test("forward and reverse, independent reference, paired A/B and 24th order",()=>{
  for(const s of [1,-1]){
    const x=M.analyze(log(s),9);
    assert.equal(x.pairs.length,1);
    const f=x.steady[0].features;
    assert.ok(Math.abs(f[0].angle-.1)<.001);
    assert.ok(Math.abs(f[1].angle-.04)<.001);
    assert.ok(Math.abs(f[1].amp-4)<.02);
    assert.ok(Math.abs(x.pairs[0].changes[3]-80)<.01);
  }
});
test("no angle reference, invalid table, different damping, corrupt angle and short tests",()=>{
  const c=log(1,false);
  assert.equal(M.analyze(c,9).steady[0].features[0].angle,null);
  c[11].fill(1,6000);assert.equal(M.analyze(c,9).pairs.length,0);
  c[11].fill(0);c[8].fill(0);assert.equal(M.analyze(c,9).pairs.length,0);
  c[8].fill(1);c[12].fill(0);assert.equal(M.analyze(c,9).pairs.length,0);
  assert.throws(()=>M.csv("time_s,x\n0,1"));
  assert.throws(()=>M.analyze(c.map(y=>y.slice(0,3)),9));
});
test("raw buffer and discontinuities, braking time measured separately from percent band",()=>{
  const n=4000,buf=new ArrayBuffer(8+n*56);
  new Uint32Array(buf,0,2).set([3,1]);
  const t=new Float64Array(buf,8,n),r=new Float32Array(buf,8+n*8,n),y=new Float32Array(buf,8+n*12,n);
  new Float32Array(buf,8+n*(8+4*10),n).fill(1);
  for(let k=0;k<n;k++){t[k]=k/2000;r[k]=k<2000?900:0;y[k]=Math.min(900,Math.max(0,900-5*(k-2000)));}
  const m=M.snapshot(buf).steps[0];
  assert.ok(Math.abs(m.rise-72)<1e-6&&m.rpm5>m.settle);
  for(let k=2000;k<n;k++)t[k]+=.1;
  assert.equal(M.snapshot(buf).steps.length,0);
});

const test=require("node:test"),assert=require("node:assert/strict");
const {cut,tests}=require("../ui/bench.js");
const {analyze}=require("../ui/bench-metrics.js");
function capture(group,n,fill){
  const buf=new ArrayBuffer(8+n*56);
  new Uint32Array(buf,0,2).set([group,0]);
  const t=new Float64Array(buf,8,n);
  const columns=Array.from({length:12},(_,i)=>new Float32Array(buf,8+n*(8+4*i),n));
  for(let i=0;i<n;i++){
    t[i]=i/2000;
    fill(i,t[i]).forEach((x,j)=>columns[j][i]=x);
  }
  return buf;
}
test("test window rejects stale or foreign data and keeps complete position legs",()=>{
  assert.equal(Object.keys(tests).length,6);
  const buf=capture(11,27000,i=>{
    const m=Math.floor(i/2000),goal=(m%2)*5,fb=i%2000<100&&m?5-goal:goal;
    return [goal,goal,fb,goal-fb,goal-fb,0,0,0,0,0,0,goal===fb?5:1];
  });
  assert.throws(()=>cut(buf,11,-1));
  assert.throws(()=>cut(buf,9,.1));
  const data=cut(buf,11,1.5);
  const r=analyze("ff",{data,ff:[.8,.88]});
  assert.equal(r.rows.length,2);assert.equal(r.rows[0][4],"50");
  assert.throws(()=>analyze("ff",{data,ff:[.8,.8]}));
  const one=cut(buf,11,7.5);
  assert.equal(analyze("position",{data:one}).rows.length,6);
  assert.throws(()=>analyze("position",{data}));
});
test("current pulse estimates first order bandwidth and rejects incomplete trace",()=>{
  const data={trigger:32,hz:20000,bw:800,rows:Array.from({length:192},(_,i)=>{
    const target=i>=32?.3:0;
    return [target,0,target,0,target*(1-Math.exp(-2*Math.PI*800*(i-32)/20000)),0,0,0];
  })};
  assert.ok(Math.abs(Number(analyze("current",{data}).rows[0][2])-800)<15);
  data.rows.pop();assert.throws(()=>analyze("current",{data}));
});
test("speed uses a full 14-tone trace",()=>{
  const plan=[10,20,30,40,50,60,66,70,74,80,90,100,120,140];
  const data=capture(3,56000,(_,t)=>{
    const h=plan[Math.floor(t/2)],p=t%2*2*Math.PI*h;
    return [400,400+20*Math.sin(p-Math.atan(h/70))/Math.hypot(1,h/70),400+(t%2<1.8?20*Math.sin(p):0),0,0,0,0,0,0,1.2,1,0];
  });
  assert.equal(analyze("speed",{data}).rows.length,14);
  assert.throws(()=>analyze("speed",{data:cut(data,3,3)}));
});
test("encoder compares simultaneous candidates, cog requires both states",()=>{
  const data=capture(10,8000,(_,t)=>[120,0,0,0,120+Math.sin(8*t),120+.5*Math.sin(8*t),0,0,0,3,2,0]);
  assert.equal(analyze("encoder",{data}).rows[0][4],"50");
  const cog=capture(9,16000,(_,t)=>{
    const on=t>=4,a=t*4*Math.PI,r=a%(2*Math.PI);
    return [120,120+(on?1:2)*Math.cos(24*a),r,0,0,on?.01*Math.cos(24*a):0,+on,1,0,0,0,Math.round(r/(2*Math.PI)*2097152)%2097152];
  });
  assert.equal(analyze("cog",{data:cog}).rows[0][3],"50");
  assert.throws(()=>analyze("cog",{data:cut(cog,9,4.1)}));
});

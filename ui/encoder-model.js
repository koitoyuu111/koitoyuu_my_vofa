// Encoder experiment for the 4310. Phase is referenced to directed mechanical zero.
// No calibration is inferred from overall variance alone.
(function(root){
"use strict";
const pi=Math.PI,tau=pi*2,N=256,orders=[2,8];
const add=([a,b],[c,d])=>[a+c,b+d],sub=([a,b],[c,d])=>[a-c,b-d];
const mul=([a,b],x)=>[a*x,b*x],rot=([a,b],r)=>[a*Math.cos(r)-b*Math.sin(r),a*Math.sin(r)+b*Math.cos(r)];
const mag=z=>Math.hypot(...z),mean=v=>mul(v.reduce(add,[0,0]),1/v.length);
const phase=z=>Math.atan2(z[1],z[0]);
function ac(x){
  const m=x.reduce((a,b)=>a+b,0)/x.length;
  return x.map(v=>v-m);
}
const rms=x=>Math.sqrt(x.reduce((s,y)=>s+y*y,0)/x.length);
function harmonic(x,k){
  let a=0,b=0;
  x.forEach((v,i)=>{const p=tau*k*i/N;a+=v*Math.cos(p);b-=v*Math.sin(p);});
  return [2*a/N,2*b/N];
}
// Interpolate on the same absolute angle grid in both directions.
function sample(c,i,j,row){
  const sign=Math.sign(row.rpm),first=sign*c[3][i]/tau;
  const lo=Math.ceil(first*N),cycles=row.turns,columns=[2,5,9];
  const wave=columns.map(()=>Array(N).fill(0));
  let prev=first,pos=first,count=0;
  for(let k=i+1;k<j&&count<cycles*N;k++){
    let dx=sign*(c[3][k]-c[3][k-1])/tau;
    pos+=dx-Math.round(dx);
    if(pos>prev){
      while(count<cycles*N&&(lo+count)/N<=pos){
        const f=((lo+count)/N-prev)/(pos-prev),bin=((lo+count)*sign%N+N)%N;
        for(let m=0;m<3;m++){
          const y=c[columns[m]];
          wave[m][bin]+=y[k-1]+(y[k]-y[k-1])*f;
        }
        count++;
      }
    }
    prev=pos;
  }
  if(count<cycles*N)return null;
  const [speed,iq,raw]=wave.map(x=>ac(x.map(v=>v/cycles)));
  const rpm=row.rpm;
  const dir=Math.abs(c[3][i]/tau-c[12][i]/2097152)<4e-6?
    (Math.abs(c[3][i+1]/tau-c[12][i+1]/2097152)<4e-6?1:-1):-1;
  const features=orders.map(k=>{
    // Align the centre of the six-point encoder velocity window (2.5 x 50 us).
    const w=k*rpm*pi/30;
    const a=rot(harmonic(raw,k),w*.000125),v=harmonic(speed,k);
    return {acc:mul([-a[1],a[0]],w),iq:harmonic(iq,k),
      gain:Math.min(1.05,mag(v)/Math.max(.001,mag(a))),lag:phase(v)-phase(a)};
  });
  return {rpm,start:row.start,cycles,speed,features,dir,on:row.on,damping:row.damping};
}
function regression(rows){
  const x=rows.map(r=>(r.rpm/800)**2);
  const cx=x.reduce((a,b)=>a+b)/x.length,cy=mean(rows.map(d=>d.y));
  const slope=mul(rows.reduce((s,d,i)=>add(s,mul(sub(d.y,cy),x[i]-cx)),[0,0]),1/x.reduce((s,v)=>s+(v-cx)**2,0));
  return {slope,predict:r=>add(cy,mul(slope,(r/800)**2-cx))};
}
function identify(rows,gain=100000){
  const pool=rows.filter(x=>x&&!x.on&&x.cycles>=2);
  if(!pool.length)return null;
  const sig=pool[0];
  if(pool.some(r=>r.damping!==sig.damping||r.dir!==sig.dir))return {issue:"方向标定或阻尼不一致，请分开采集"};
  const pairs=[...new Set(pool.map(r=>r.rpm))].filter(v=>v>0&&pool.some(r=>r.rpm===-v)).sort((a,b)=>a-b);
  if(pairs.length<3)return {issue:"自动辨识需要至少三档同绝对转速的正反转记录，齿槽关闭，每段稳态至少两圈"};
  const fits=orders.map((k,m)=>{
    const data=pairs.map(rpm=>{
      const ys=[rpm,-rpm].map(n=>mean(pool.filter(s=>s.rpm===n).map(s=>{
        const f=s.features[m];return sub(f.acc,mul(f.iq,gain));
      })));
      return {rpm,y:mean(ys),ys};
    });
    const fit=regression(data);
    let err=0,energy=0;
    const residual=data.map((d,i)=>{
      const pred=regression(data.filter((_,j)=>j!==i)).predict(d.rpm);
      const diffs=d.ys.map(y=>{energy+=mag(y)**2;const delta=mag(sub(y,pred));err+=delta**2;return delta/gain*1000;});
      return {rpm:d.rpm,diffs};
    });
    const error=energy>1e-8?Math.sqrt(err/energy):1;
    const coeff=mul(fit.slope,-6/(k*800*pi/30)**2);
    const amp=mag(coeff);
    return {k,coeff,amp,phase:phase(coeff)*180/pi,error,residual,
      ok:error<=.25&&amp>1e-5&&amp<=(k===2 ? .6 : .15)};
  });
  return {pairs,fits,dir:sig.dir,gain};
}
function preview(row,coeff){
  const delta=Array(N).fill(0);
  row.features.forEach((h,m)=>{
    const k=orders[m],e=coeff.slice(m*2,m*2+2);
    const z=mul(rot(e,pi/2+h.lag),k*row.rpm*pi/180*h.gain);
    for(let i=0;i<N;i++)delta[i]+=z[0]*Math.cos(k*tau*i/N)-z[1]*Math.sin(k*tau*i/N);
  });
  const after=row.speed.map((v,i)=>v-delta[i]);
  return {after,delta,beforeRms:rms(row.speed),afterRms:rms(after),
    bars:Array.from({length:24},(_,i)=>[mag(harmonic(row.speed,i+1)),mag(harmonic(after,i+1))])};
}
const api={sample,identify,preview};
if(typeof module!=="undefined")module.exports=api;
else root.EncoderModel=api;
})(globalThis);

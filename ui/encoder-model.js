// Encoder experiment for the 4310. Phase is referenced to directed mechanical zero.
// No calibration is inferred from overall variance alone.
(function(root){
"use strict";
const pi=Math.PI,tau=pi*2,N=512,orders=Object.freeze([2,8,16,24,32,40,48]);
const add=([a,b],[c,d])=>[a+c,b+d],sub=([a,b],[c,d])=>[a-c,b-d];
const mul=([a,b],x)=>[a*x,b*x],rot=([a,b],r)=>[a*Math.cos(r)-b*Math.sin(r),a*Math.sin(r)+b*Math.cos(r)];
const mag=z=>Math.hypot(...z),mean=v=>mul(v.reduce(add,[0,0]),1/v.length);
const phase=z=>Math.atan2(z[1],z[0]);
function phaseDiff(a,b){
  if(mag(a)<1e-8||mag(b)<1e-8)return 180;
  const x=phase(a)-phase(b);
  return Math.abs(Math.atan2(Math.sin(x),Math.cos(x)))*180/pi;
}
function ac(x){
  const m=x.reduce((a,b)=>a+b,0)/x.length;
  return x.map(v=>v-m);
}
const rms=x=>Math.sqrt(x.reduce((s,y)=>s+y*y,0)/x.length);
function harmonic(x,k){
  let a=0,b=0;
  x.forEach((v,i)=>{const p=tau*k*i/x.length;a+=v*Math.cos(p);b-=v*Math.sin(p);});
  return [2*a/x.length,2*b/x.length];
}
// Interpolate on the same absolute angle grid in both directions.
function sample(c,i,j,row){
  const sign=Math.sign(row.rpm),first=sign*c[3][i]/tau;
  const lo=Math.ceil(first*N),cycles=row.turns,columns=[2,5,9];
  const wave=columns.map(()=>Array(N).fill(0));
  let prev=first,pos=first,count=0,maxArc=0,dir=0;
  for(let k=i+1;k<j&&count<cycles*N;k++){
    let dx=sign*(c[3][k]-c[3][k-1])/tau;
    dx-=Math.round(dx);
    maxArc=Math.max(dx,maxArc);
    pos+=dx;
    if(!dir){
      const a=c[3][k]/tau,b=c[12][k]/2097152;
      const plus=Math.abs(a-b-Math.round(a-b))<4e-6;
      const minus=Math.abs(a+b-Math.round(a+b))<4e-6;
      if(plus!==minus)dir=plus?1:-1;
    }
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
  if(count<cycles*N||!dir)return null;
  const [speed,iq,raw]=wave.map(x=>ac(x.map(v=>v/cycles)));
  const rpm=row.rpm;
  const features=orders.map(k=>{
    // Centre of the six-point estimator is 2.5 x 50 us behind the current angle.
    const w=k*rpm*pi/30;
    const a=rot(harmonic(raw,k),w*.000125),v=harmonic(speed,k);
    return {acc:mul([-a[1],a[0]],w),iq:harmonic(iq,k),sparse:maxArc*k>.25,
      gain:Math.min(1.05,mag(v)/Math.max(.001,mag(a))),lag:phase(v)-phase(a)};
  });
  // Preserve full steady samples, including DC error and asynchronous noise for the peak test.
  const points=row.on?null:new Float64Array(2*(j-i));
  if(points)for(let k=i;k<j;k++){
    points[2*(k-i)]=c[3][k]/tau;
    points[2*(k-i)+1]=c[2][k]-rpm;
  }
  return {rpm,start:row.start,cycles,speed,features,dir,on:row.on,damping:row.damping,points};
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
  if(!(gain>0&&Number.isFinite(gain)))return {issue:"机械增益需为正数"};
  if(pool.some(r=>r.damping!==sig.damping||r.dir!==sig.dir))return {issue:"方向标定或阻尼不一致，请分开采集"};
  const groups=new Map();
  for(const r of pool){
    if(!groups.has(r.rpm))groups.set(r.rpm,[]);
    groups.get(r.rpm).push(r);
  }
  const pairs=[...groups.keys()].filter(v=>v>0&&groups.has(-v)).sort((a,b)=>a-b);
  if(pairs.length<3)return {issue:"自动辨识需要至少三档同绝对转速的正反转记录，齿槽关闭，每段稳态至少两圈"};
  const fits=orders.slice(0,Math.min(...pool.map(r=>r.features.length))).map((k,m)=>{
    let sparse=false;
    const data=pairs.map(rpm=>{
      const ys=[rpm,-rpm].map(n=>mean(groups.get(n).map(s=>{
        const f=s.features[m];
        if(f.sparse)sparse=true;
        return sub(f.acc,mul(f.iq,gain));
      })));
      return {rpm,y:mean(ys),ys};
    });
    const fit=regression(data);
    const slopes=[0,1].map(index=>regression(data.map(d=>({rpm:d.rpm,y:d.ys[index]}))).slope);
    const reverseDelta=phaseDiff(...slopes);
    let err=0,energy=0;
    const residual=data.map((d,i)=>{
      const cv=regression(data.filter((_,j)=>j!==i)),pred=cv.predict(d.rpm);
      const diffs=d.ys.map(y=>{energy+=mag(y)**2;const delta=mag(sub(y,pred));err+=delta**2;return delta/gain*1000;});
      return {rpm:d.rpm,diffs,phaseDelta:phaseDiff(cv.slope,fit.slope)};
    });
    const speedDelta=Math.max(...residual.map(s=>s.phaseDelta));
    const error=energy>1e-8?Math.sqrt(err/energy):1;
    const coeff=mul(fit.slope,-6/(k*800*pi/30)**2),amp=mag(coeff);
    const reason=sparse?"角采样不足":!(amp>1e-5&&k*amp<=1.2)?"幅值越界":
      !(error<=.25)?"留出误差大":!(reverseDelta<=30)?"正反相位差大":!(speedDelta<=20)?"跨速相位差大":"";
    return {k,coeff,amp,phase:phase(coeff)*180/pi,error,residual,speedDelta,reverseDelta,reason,ok:!reason};
  });
  return {pairs,fits,dir:sig.dir,gain};
}
function validate(values,legacy=false){
  if(values.length!==orders.length*2||!values.every(Number.isFinite))return "未获取有效系数";
  if(legacy&&values.slice(4).some(Boolean))return "旧固件仅支持 2、8 阶，请取消高阶或更新固件";
  const slopes=orders.map((n,m)=>n*Math.hypot(values[m*2],values[m*2+1]));
  if(!slopes.some(Boolean))return "请启用至少一个合格阶次并设定比例";
  if(slopes.some(v=>v>1.2)||slopes.reduce((a,b)=>a+b,0)>2)return "角误差斜率超限，请调低比例";
  return "";
}
function preview(row,coeff,withBars=true){
  const len=row.speed.length,delta=Array(len).fill(0);
  row.features.forEach((h,m)=>{
    const k=orders[m],e=coeff.slice(m*2,m*2+2);
    if(e.length!==2||!e.some(Boolean))return;
    const z=mul(rot(e,pi/2+h.lag),k*row.rpm*pi/180*h.gain);
    for(let i=0;i<len;i++)delta[i]+=z[0]*Math.cos(k*tau*i/len)-z[1]*Math.sin(k*tau*i/len);
  });
  const after=row.speed.map((v,i)=>v-delta[i]);
  const result={after,delta,beforeRms:rms(row.speed),afterRms:rms(after)};
  if(withBars)result.bars=Array.from({length:48},(_,i)=>[mag(harmonic(row.speed,i+1)),mag(harmonic(after,i+1))]);
  if(row.points?.length){
    const limit=.005*Math.abs(row.rpm),p=row.points;
    let peak0=0,peak1=0,pass0=0,pass1=0;
    for(let i=0;i<p.length;i+=2){
      const a=(p[i]-Math.floor(p[i]))*len,k=Math.floor(a),frac=a-k;
      const raw=p[i+1],predicted=raw-(1-frac)*delta[k]-frac*delta[(k+1)%len];
      peak0=Math.max(peak0,Math.abs(raw));peak1=Math.max(peak1,Math.abs(predicted));
      if(Math.abs(raw)<=limit)pass0++;
      if(Math.abs(predicted)<=limit)pass1++;
    }
    Object.assign(result,{peak0,peak1,limit,pass0:200*pass0/p.length,pass1:200*pass1/p.length});
  }
  return result;
}
const api={sample,identify,preview,orders,validate};
if(typeof module!=="undefined")module.exports=api;
else root.EncoderModel=api;
})(globalThis);

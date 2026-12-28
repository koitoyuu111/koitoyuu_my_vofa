// Shared by the capture widget, the offline worker and the regression tests.
(function(root){
  "use strict";
  if(typeof importScripts==="function")importScripts("encoder-model.js");
  const model=typeof module!=="undefined"?require("./encoder-model.js"):root.EncoderModel;
  const tau=2*Math.PI, orders=[2,8,16,24], bins=256;
  const fmt=(n,d=2)=>Number.isFinite(n)?String(+n.toFixed(d)):"—";
  const wrap=x=>x-Math.round(x);
  function stats(x,i,j){
    let mean=0,m2=0,lo=Infinity,hi=-Infinity;
    for(let k=i;k<j;k++){
      const a=x[k],delta=a-mean;
      mean+=delta/(k-i+1);m2+=delta*(a-mean);
      lo=Math.min(lo,a);hi=Math.max(hi,a);
    }
    return {mean,sd:Math.sqrt(Math.max(0,m2/(j-i))),lo,hi};
  }
  // Evaluate every acquired sample. Only the preview uses a min/max envelope.
  function accuracy(t,y,iq,i,j,rpm){
    const n=j-i,band=.005*Math.abs(rpm),abs=new Float64Array(n);
    const bins=Math.min(n,480),envelope=[];
    let count=0,max=-Infinity,min=Infinity;
    for(let b=0;b<bins;b++){
      const start=i+Math.floor(b*n/bins),end=i+Math.floor((b+1)*n/bins);
      let lo=Infinity,hi=-Infinity;
      for(let k=start;k<end;k++){
        const e=y[k]-rpm;
        lo=Math.min(lo,e);hi=Math.max(hi,e);
        abs[k-i]=Math.abs(e);
        if(abs[k-i]<=band)count++;
      }
      min=Math.min(min,lo);max=Math.max(max,hi);
      envelope.push([(t[start]-t[i])*1000,lo,hi]);
    }
    abs.sort();
    const p=.999*(n-1),a=Math.floor(p),peak=abs[n-1];
    return {n,band,min,max,peak,percent:100*peak/Math.abs(rpm),coverage:100*count/n,
      p999:abs[a]+(p-a)*(abs[Math.ceil(p)]-abs[a]),iqSd:1000*stats(iq,i,j).sd,
      lengthMs:1000*(t[j-1]-t[i]),envelope};
  }
  // Solve |C(z) G/(jw) Hcurrent Hspeed|=1. Keep the measured PI zero
  // (or 3.3.0 default) fixed. Beta is deliberately outside the return ratio.
  function design({target=50,gain=100000,kt,inertia,beta=.85,fc=280,current=800,
                   kp=.003,ki=.16}={}){
    const positive=x=>Number.isFinite(x)&&x>0;
    if(kt!=null||inertia!=null){
      if(!positive(kt)||!positive(inertia))throw Error("请同时输入正数 Kt 和总惯量 J");
      gain=60*kt/(tau*inertia);
    }
    if(![gain,kp,ki,fc,current,target].every(positive)||!Number.isFinite(beta)||beta<0||beta>1||
       fc<50||fc>2000||current<20||current>2000||target>=Math.min(current,fc))
      throw Error("检查增益与频率。目标应低于电流带宽及测速低通，β 范围 0～1");
    const ts=.0001,w=tau*target,zero=ki/kp,ratio=Math.tan(w/40000)/Math.tan(Math.PI*fc/20000);
    const lpf=Math.hypot(1-ratio*ratio,2*.707*ratio);
    const c=Math.hypot(1+zero*ts/2,zero*ts/(2*Math.tan(w*ts/2)));
    const p=w*Math.hypot(1,target/current)*lpf/(gain*c),i=p*zero;
    if(!positive(p)||!positive(i)||p>1||i>5)throw Error("推算的 PI 超出参数范围，请核对单位与频率");
    // Predict tracking separately from the return ratio. Preset weighting
    // changes the reference path only. Exclude transport delay and saturation.
    function tracking(f){
      const w=tau*f,q=Math.tan(w/40000)/Math.tan(Math.PI*fc/20000);
      const cr=p+i*ts/2,ci=-i*ts/(2*Math.tan(w*ts/2));
      const amp=Math.hypot(cr,ci)*gain/(w*Math.hypot(1,f/current)*Math.hypot(1-q*q,1.414*q));
      const phase=Math.atan2(ci,cr)-Math.PI/2-Math.atan(f/current)-Math.atan2(1.414*q,1-q*q);
      const alpha=ts*zero/(1+ts*zero);
      const ar=1-(1-alpha)*Math.cos(w*ts),ai=(1-alpha)*Math.sin(w*ts);
      const filt=Math.hypot(beta*ar+(1-beta)*alpha,beta*ai)/Math.hypot(ar,ai);
      return filt*amp/Math.hypot(1+amp*Math.cos(phase),amp*Math.sin(phase));
    }
    let bandwidth=null;
    for(let hi=Math.min(0.1,target/10);hi<4500;hi*=1.025){
      if(tracking(hi)>Math.SQRT1_2)continue;
      let lo=hi/1.025;
      for(let j=0;j<18;j++){
        const mid=(lo+hi)/2;
        if(tracking(mid)>Math.SQRT1_2)lo=mid;else hi=mid;
      }
      bandwidth=hi;break;
    }
    return {kp:p,ki:i,zeroHz:zero/tau,gain,beta,target,bandwidth};
  }
  // Time in seconds. Thresholds are fractions of signed command delta, including braking.
  function step(t,y,i,j,from,to,current=false){
    const d=to-from;
    if(!i||!d||j-i<5)return null;
    const ms=k=>(t[k]-t[i])*1000;
    const cross=level=>{
      if((y[i]-from)/d>=level)return null;
      for(let k=i+1;k<j;k++){
        const b=(y[k]-from)/d;
        if(b>=level){
          const a=(y[k-1]-from)/d;
          return ms(k-1)+(ms(k)-ms(k-1))*(level-a)/(b-a);
        }
      }
      return null;
    };
    const a=cross(.1),b=cross(.9);
    let peak=y[i],last=i-1,last5=i-1,tail=i;
    for(let k=i;k<j;k++){
      if((current||ms(k)<=50)&&(y[k]-peak)*d>0)peak=y[k];
      if(Math.abs(y[k]-to)>Math.abs(d)*.05)last=k;
      if(Math.abs(y[k]-to)>5)last5=k;
      if(ms(k)<500)tail=k+1;
    }
    if(current)tail=j-Math.max(3,Math.floor((j-i)*.2));
    const settled=last+1<j && ms(j-1)-ms(last+1)>=(current ? .5 : 20);
    return {from,to,start:t[i],rise:a==null||b==null?null:b-a,peak,
      rpm5:!current&&last5+1<j&&ms(j-1)-ms(last5+1)>=20?ms(last5+1):null,
      over:Math.max(0,100*(peak-to)/d),settle:settled?ms(last+1):null,
      error:j-tail>=3?stats(y,tail,j).mean-to:null};
  }
  function trace(z,q){
    const i=z.trigger,rows=z.rows;
    if(!i||i>=rows.length||!(z.hz>0))return null;
    if(rows.some((row,k)=>k>=i&&row[q]!==rows[i][q]))return null;
    return step(rows.map((_,k)=>(k-i)/z.hz),rows.map(r=>r[q+4]),i,rows.length,rows[i-1][q],rows[i][q],true);
  }
  function summary(m){
    return "10–90%  "+fmt(m.rise,3)+" ms    ·    超调 "+fmt(m.over)+"%    ·    ±5% 调节 "+fmt(m.settle,3)+" ms    ·    末段误差 "+fmt(m.error==null?null:m.error*1000,2)+" mA";
  }
  const basis=orders.map(order=>Array.from({length:bins},(_,i)=>[Math.cos(tau*order*i/bins),-Math.sin(tau*order*i/bins)]));
  function spectrum(c,i,j,group){
    const sign=Math.sign(c[1][i]),direct=group===9,ref=direct&&c.length===14;
    const x=new Float64Array(j-i),dt=(c[0][j-1]-c[0][i])/(j-i-1);
    let plus=true,minus=true,high=0,zero=0;
    for(let k=i;k<j;k++){
      if(direct){
        const angle=c[3][k]/tau,code=c[12][k];
        if(angle<0||angle>1.000001||!Number.isInteger(code)||code<0||code>=2097152)throw Error("机械角或角码异常");
        plus=plus&&Math.abs(wrap(angle-code/2097152))<4e-6;
        minus=minus&&Math.abs(wrap(angle+code/2097152))<4e-6;
        if(!plus&&!minus)throw Error("机械角与原始码不符");
        if(k===i)zero=angle;
      }
      if(k===i)continue;
      const dx=direct?wrap((c[3][k]-c[3][k-1])/tau):dt*(c[2][k]+c[2][k-1])/120;
      const p=x[k-i]=x[k-i-1]+sign*dx;
      if(high-p>.0005||sign*dx>=1/48)throw Error("角度回退或角采样不足");
      high=Math.max(high,p);
    }
    const turns=Math.floor(x[x.length-1]+1e-9);
    if(turns<2)throw Error("不足两整圈");
    if(direct&&Math.abs(x[x.length-1]*60/(dt*(j-i-1))/Math.abs(c[1][i])-1)>.15)throw Error("角速度不符");
    const sums=orders.map(()=>[0,0,0,0,0]);
    let p=1,previous=0,offset=0;
    for(let n=0;n<turns;n++){
      const ab=orders.map(()=>[0,0,0,0]);
      for(let l=0;l<bins;l++){
        const a=n+l/bins;
        while(p<x.length&&(x[p]<a||x[p]<=x[p-1]))p++;
        if(p===x.length)throw Error("整圈插值失败");
        const mix=(a-x[p-1])/(x[p]-x[p-1]),k=i+p;
        const v=c[2][k-1]+mix*(c[2][k]-c[2][k-1]);
        let e=0;
        if(ref){
          const ext=(c[13][k-1]/tau)+mix*wrap((c[13][k]-c[13][k-1])/tau);
          e=wrap(zero+sign*a-ext);
          if(n===0&&l===0)offset=e;
          e=wrap(e-offset)*360;
          if(Math.abs(e-previous)>2||Math.abs(e)>30)throw Error("独立角度基准方向或同步异常");
          previous=e;
        }
        for(let m=0;m<orders.length;m++){
          const [co,si]=basis[m][l],b=ab[m];
          b[0]+=co*v;b[1]+=si*v;b[2]+=co*e;b[3]+=si*e;
        }
      }
      ab.forEach(([a,b,h,k],m)=>{
        const s=sums[m];
        s[0]+=a;s[1]+=b;s[2]+=Math.hypot(a,b);s[3]+=h;s[4]+=k;
      });
    }
    const scale=2/(turns*bins);
    const features=sums.map(([a,b,m,h,k],i)=>({
      order:orders[i],amp:(direct?Math.hypot(a,b):m)*scale,
      coherence:m>1e-7?Math.hypot(a,b)/m:null,angle:ref?Math.hypot(h,k)*scale:null
    }));
    return {turns,features};
  }
  function pairs(rows){
    const waiting=new Map(),out=[];
    for(const r of rows){
      if(!r.features||r.valid!==1||!r.turns)continue;
      const key=r.rpm+"/"+r.damping,prev=waiting.get(key);
      if(!prev||r.on===prev.on){waiting.set(key,r);continue;}
      const [off,on]=r.on?[prev,r]:[r,prev];
      const change=(a,b)=>a>1e-6?100*(1-b/a):null;
      out.push({rpm:r.rpm,damping:r.damping,off:off.sd,on:on.sd,delta:change(off.sd,on.sd),
        peakDelta:change(off.acc.peak,on.acc.peak),iqDelta:change(off.acc.iqSd,on.acc.iqSd),
        peakOff:off.acc.peak,peakOn:on.acc.peak,iqOff:off.acc.iqSd,iqOn:on.acc.iqSd,
        offTime:off.start,onTime:on.start,comp:on.comp,
        changes:off.features.map((f,k)=>change(f.amp,on.features[k].amp))});
      waiting.delete(key);
    }
    return out;
  }
  // Locate contiguous tones from actual 10 kHz reference, not the host send time.
  function bandwidth(c){
    const [t,target,v,ref]=c,plan=[10,20,30,40,50,60,66,70,74,80,90,100,120,140];
    const tones=[];
    let start=-1,last=-1;
    function measure(i,j){
      if(i<0||t[j]-t[i]<1.70||t[j]-t[i]>1.85)return;
      let count=0;
      for(let p=i+1;p<=j;p++){
        if(t[p]<t[p-1]||t[p]-t[p-1]>.006||c[11][p]!==1||target[p]!==400||
            c[7][p]!==c[7][i]||c[8][p]!==c[8][i]||c[12][p]!==c[12][i]||
            Math.abs(c[4][p])>=.95*c[10][p])return;
        if(ref[p-1]<=400&&ref[p]>400)count++;
      }
      const estimate=(count+1)/(t[j]-t[i]);
      const f=plan.find(h=>Math.abs(h-estimate)<.65);
      if(!f)return;
      let a=0,b=0,d=0,e=0,u=0,w=0,n=0;
      for(let p=i;p<=j;p++){
        const dt=t[p]-t[i];
        if(dt<.2||dt>=1.7)continue;
        const s=Math.sin(tau*f*dt),co=Math.cos(tau*f*dt);
        a+=(ref[p]-400)*s;b+=(ref[p]-400)*co;
        d+=(v[p]-400)*s;e+=(v[p]-400)*co;
        u+=c[4][p]*s;w+=c[4][p]*co;n++;
      }
      const amp=Math.hypot(a,b)*2/n;
      if(n<1500||!(amp>=18&&amp<=22))return;
      const gain=Math.hypot(d,e)/Math.hypot(a,b);
      const kp=c[7][i],ki=c[8][i],ts=.0001;
      const controller=Math.hypot(kp+ki*ts/2,ki*ts/(2*Math.tan(Math.PI*f*ts)));
      const iqPeak=2*Math.hypot(u,w)/n;
      const loop=controller*gain*amp/iqPeak;
      const loopDb=kp>0&&ki>=0&&iqPeak>1e-5&&Number.isFinite(loop)&&loop>0?20*Math.log10(loop):null;
      tones.push({hz:f,gain,db:20*Math.log10(gain),phase:Math.atan2(e*a-d*b,d*a+e*b)*180/Math.PI,
        loopDb,kp,ki,fc:c[12][i],
        t:t[i],amp,config:[7,8,10,12].map(k=>c[k][i]).join("/")});
    }
    for(let k=0;k<t.length;k++){
      if(target[k]===400&&Math.abs(ref[k]-400)>.1&&Math.abs(ref[k]-400)<=20.01){
        if(last>=0&&t[k]-t[last]>.08){measure(start,last);start=-1;}
        if(start<0)start=k;
        last=k;
      }
    }
    measure(start,last);
    if(!tones.length)return null;
    const rows=tones.slice(Math.max(0,tones.map(x=>x.hz).lastIndexOf(10)));
    let hz=null,crossover=null;
    const complete=rows.length===plan.length&&rows.every((r,i)=>r.hz===plan[i]&&
      r.config===rows[0].config&&Math.abs(r.t-rows[0].t-i*2)<.05);
    if(complete){
      for(let i=1;i<rows.length;i++){
        const a=rows[i-1],b=rows[i];
        if(hz==null&&a.db>-3.0103&&b.db<=-3.0103)
          hz=a.hz+(b.hz-a.hz)*(-3.0103-a.db)/(b.db-a.db);
        if(crossover==null&&a.loopDb>0&&b.loopDb!=null&&b.loopDb<=0)
          crossover=a.hz+(b.hz-a.hz)*(-a.loopDb)/(b.loopDb-a.loopDb);
      }
    }
    return {rows,hz,complete,crossover};
  }
  // Group 11 uses signed, continuous degrees. Never fold a multi-turn error.
  function position(c){
    const [t,goal,ref,fb,follow,end,,,,,iqRef,iq,state]=c;
    const n=t.length,moves=[],faults=[],repeats=new Map();
    const active=i=>state[i]>=1&&state[i]<=5;
    const continuous=i=>i>0&&t[i]>t[i-1]&&t[i]-t[i-1]<.01;
    for(let i=0;i<n;i++){
      if(!Number.isInteger(state[i])||!(state[i]>=0&&state[i]<=5||state[i]>=11&&state[i]<=14)||
         Math.abs(follow[i]-ref[i]+fb[i])>.01||Math.abs(end[i]-goal[i]+fb[i])>.01)
        throw Error("位置通道或状态不匹配，请核对组 11");
      if(state[i]>=11&&(!i||state[i]!==state[i-1]))faults.push({t:t[i],code:state[i]});
    }
    for(let a=0,b;a<n;a=b){
      b=a+1;
      if(!active(a))continue;
      while(b<n&&active(b)&&continuous(b)&&goal[b]===goal[a])b++;
      if(!continuous(a)||!active(a-1)||goal[a-1]===goal[a])continue;
      const start=fb[a-1],target=goal[a],dir=Math.sign(target-start),span=Math.abs(target-start);
      if(span<.0001)continue;
      let t10,t90,over=0,peak=0,imax=0,firstHold,hold=b;
      const tol=[.1,.2,.5],inside=[a,a,a];
      for(let k=a;k<b;k++){
        const frac=(fb[k]-start)*dir/span;
        if(t10==null&&frac>=.1)t10=t[k];
        if(t90==null&&frac>=.9)t90=t[k];
        over=Math.max(over,(fb[k]-target)*dir);
        peak=Math.max(peak,Math.abs(follow[k]));
        imax=Math.max(imax,Math.abs(iq[k]));
        if(state[k]===5&&firstHold==null)firstHold=t[k];
        for(let j=0;j<3;j++)if(Math.abs(end[k])>tol[j])inside[j]=k+1;
      }
      while(hold>a&&state[hold-1]===5&&t[b-1]-t[hold-1]<=.1)hold--;
      const ok=hold<b&&t[b-1]-t[hold]>=.05;
      let lo=Infinity,hi=-Infinity,sum=0;
      for(let k=hold;k<b;k++){lo=Math.min(lo,fb[k]);hi=Math.max(hi,fb[k]);sum+=fb[k];}
      const mean=ok?sum/(b-hold):null;
      if(ok){
        const key=target.toFixed(3)+"/"+dir;
        const r=repeats.get(key)||{target,dir,count:0,min:Infinity,max:-Infinity};
        r.count++;r.min=Math.min(r.min,mean);r.max=Math.max(r.max,mean);
        repeats.set(key,r);
      }
      const settle=inside.map(i=>i<b&&t[b-1]-t[i]>=.05?(t[i]-t[a])*1000:null);
      moves.push({t:t[a],start,target,rise:t10!=null&&t90!=null?(t90-t10)*1000:null,
        over,percent:over/span*100,peak,imax,settle,hold:firstHold==null?null:(firstHold-t[a])*1000,
        error:ok?mean-target:null,noise:ok?hi-lo:null});
      if(moves.length>1000)throw Error("目标变化过多，请截取单次定位实验");
    }
    return {group:11,n,moves,faults,repeat:[...repeats.values()].filter(r=>r.count>1),
      notes:["识别运行中连续采样的目标变化。跳过初始片段、停机和 ≥10 ms 断点。时间从目标变化开始，包含轨迹规划。",
        "调节时间要求保持在误差带内至段末且至少 50 ms。末段到位 50 ms 后，取末尾最多 100 ms 计算静差与抖动。未满足显示 —。"]};
  }
  // 只统计固件阶段 3 的连续采样，不把等待期、停机或丢帧前后的样本拼成一次试验。
  function mitRuns(c){
    const [t,q,x,v,w,kp,kd,ff,torque,cmd,iq,kt,phase]=c;
    if(c.length!==13||phase.some(s=>!Number.isInteger(s)||s<0||s>5))
      throw Error("请核对 MIT 组 12 通道顺序和阶段");
    const runs=[];
    for(let i=0,j;i<t.length;i=j){
      j=i+1;
      if(phase[i]!==3)continue;
      const r={start:t[i],q:q[i],v:v[i],kp:kp[i],kd:kd[i],ff:ff[i],kt:kt[i],
        position:0,speed:0,request:0,limit:0,current:0};
      if(!(r.kt>0))throw Error("MIT 输出段缺少有效 Kt");
      while(j<t.length&&phase[j]===3&&t[j]>=t[j-1]&&t[j]-t[j-1]<.01)j++;
      for(let k=i;k<j;k++){
        r.position=Math.max(r.position,Math.abs(q[k]-x[k]));
        r.speed=Math.max(r.speed,Math.abs(w[k]));
        r.request=Math.max(r.request,Math.abs(torque[k]));
        r.limit=Math.max(r.limit,Math.abs(cmd[k]));
        r.current=Math.max(r.current,Math.abs(iq[k]));
      }
      r.span=(t[j-1]-t[i])*1000;
      r.end=j===t.length||t[j]<t[j-1]||t[j]-t[j-1]>=.01?"截断":
        phase[j]===5?"保护":phase[j]===4?"到期":"中断";
      runs.push(r);
      if(runs.length>1000)throw Error("MIT 片段过多，请缩小选区");
    }
    return {group:12,n:t.length,runs,notes:["仅统计阶段 3 的连续采样，间隔达到 10 ms 时分段。时长按片段首末采样计算。力矩列为限流前请求值，电流列为绝对峰值。"]};
  }
  // 两组共用方向归一化的切入指标。只使用连续的实测转速，不能由估速补洞。
  function handoffMetrics(t,v,r,i,j,known,end){
    const start=t[i],entry=v[i],dir=Math.sign(entry)||Math.sign(r[i])||1;
    let b=i,low=dir*entry,high=low,peakAt=i,lowAt=i,target=null;
    // 组 5 只上报内部斜坡，至少连续 120 ms 不变才作为参考平台。
    let flat=i;
    while(b<j&&t[b]-start<=1){
      if(known&&r[b]!==r[i]){end="改目标";break;}
      if(b>i&&r[b]!==r[b-1])flat=b;
      if(target==null&&(known||t[b]-t[flat]>=.12)&&r[b]*dir>0)target=r[b];
      if(target!=null&&r[b]!==target){end="参考变化";break;}
      const y=dir*v[b];
      if(t[b]-start<=.2&&y<low){low=y;lowAt=b;}
      if(y>high){high=y;peakAt=b;}
      b++;
    }
    const span=(t[b-1]-start)*1000;
    let recovery=null,over=null;
    if(target!=null){
      const goal=Math.abs(target);
      over=Math.max(0,100*(high/goal-1));
      let inside=null;
      for(let k=Math.max(lowAt,over>5?peakAt:i);k<b;k++){
        if(Math.abs(v[k]-target)>.05*goal)inside=null;
        else if(inside==null)inside=t[k];
        if(inside!=null&&t[k]-inside>=.1-1e-9){recovery=1000*(inside-start);break;}
      }
    }
    return {start,entry,target,span,low:dir*low,drop:Math.abs(entry)-low,
      high:dir*high,peakMs:1000*(t[peakAt]-start),over,recovery,end};
  }

  // 4310 的编码器电角跨零展开后除以 14 极对。整圈等机械角采样，圆周去偏后做同步投影。
  function smoOrders(c,i,j,mean,bias){
    if(bias==null||Math.abs(mean)<30)return null;
    const [, ,enc,err]=c,dir=Math.sign(mean),ord=[1,2,8,12,16,24];
    const turns=new Float64Array(j-i);
    for(let k=i+1;k<j;k++){
      const step=dir*wrap((enc[k]-enc[k-1])/tau)/14;
      if(step<-.0001||step>=1/48)return null;
      turns[k-i]=turns[k-i-1]+step;
    }
    const count=Math.floor(turns[j-i-1]);
    if(count<2||Math.abs(turns[j-i-1]*60/(c[0][j-1]-c[0][i])/Math.abs(mean)-1)>.1)return null;
    const wave=new Float64Array(bins);
    for(let p=1,l=0;l<count*bins;l++){
      const x=l/bins;
      while(p<turns.length&&(turns[p]<x||turns[p]<=turns[p-1]))p++;
      if(p>=turns.length)return null;
      const u=(x-turns[p-1])/(turns[p]-turns[p-1]),k=i+p;
      const e=wrap(err[k-1]/tau+u*wrap((err[k]-err[k-1])/tau)-bias/360)*360;
      if(Math.abs(e)>90)return null;
      wave[l%bins]+=e/count;
    }
    return {count,amp:ord.map(m=>{
      let a=0,b=0;
      for(let k=0;k<bins;k++){const x=tau*m*k/bins;a+=wave[k]*Math.cos(x);b+=wave[k]*Math.sin(x);}
      return 2*Math.hypot(a,b)/bins;
    })};
  }

  // 组 5 未上报强拖目标和对齐阶段。以连续 50 ms 运动作为起点，再按 250 ms 均速判稳。
  function smoSegments(t,v,i,j,base,measure){
    const blocks=[];
    for(let a=i,b;a<j;a=b){
      b=a+1;while(b<j&&t[b]-t[a]<.25)b++;
      blocks.push({a,b,mean:stats(v,a,b).mean});
    }
    let a=i,label="";
    for(let k=0;k<blocks.length;k++){
      const cur=blocks[k],p=blocks[Math.max(0,k-1)],q=blocks[Math.min(k+1,blocks.length-1)];
      const delta=Math.abs(q.mean)-Math.abs(p.mean);
      const stable=Math.max(Math.abs(q.mean-cur.mean),Math.abs(p.mean-cur.mean))<=Math.max(2,.012*Math.abs(cur.mean));
      const next=base+(blocks.length<3?" 短段":stable?" 稳速":delta>0?" 升频":" 降速");
      if(label&&label!==next){measure(a,cur.a,label);a=cur.a;}
      label=next;
    }
    if(a<j)measure(a,j,label);
  }

  function handoffReport(c){
    const [t,target,rpm,observer,ref,id,iq,d,q,integ,angle,torque,raw]=c,n=t.length;
    const names=["非运行","对齐","强拖变速","强拖恒频","交接","闭环","反馈保护","交还强拖","原向减速","电流卸载","低速确认","密集重捕获","反电势低","测速偏差","持续掉速","交接超时","低速确认超时"];
    const rows=[],events=[],faults=[],notes=[],stage=Array.from(raw,Math.abs);
    if(c.length!==13||stage.some(x=>!Number.isInteger(x)||x<60||x>76))throw Error("请核对组 13 交接阶段及通道顺序");
    const gap=k=>t[k]<=t[k-1]||t[k]-t[k-1]>=.01;
    const peak=(x,i,j)=>{const s=stats(x,i,j);return Math.max(Math.abs(s.lo),Math.abs(s.hi));};
    let invalid=0;
    for(let i=0,j;i<n;i=j){
      j=i+1;
      const code=stage[i];
      if(raw[i]<0)invalid++;
      if(code===66||code>=71){
        // 停机后固件会清状态，仅从本次连续录波中取停机前的有效样本。
        if(i&&stage[i-1]===code&&!gap(i))continue;
        let a=i;
        while(a>0&&!gap(a)&&t[i]-t[a-1]<=.100001&&raw[a-1]>=62&&raw[a-1]<=70&&raw[a-1]!==66)a--;
        const k=i-1;
        faults.push({code,label:names[code-60],time:t[i],before:a===i?null:{
          label:names[stage[k]-60],ms:1000*(t[i]-t[a]),rpm:rpm[k],estimate:observer[k],
          id:id[k],iq:iq[k],peak:peak(iq,a,i),angle:angle[k]*360/tau}});
        if(faults.length>1000)throw Error("停机记录过多，请截取单次试验");
        continue;
      }
      if(code<62)continue;
      while(j<n&&!gap(j)&&stage[j]===code){if(raw[j]<0)invalid++;j++;}
      rows.push({label:names[code-60],start:t[i],ms:1000*(t[j-1]-t[i]),angle:angle[i]*360/tau,
        id:peak(id,i,j),iq:peak(iq,i,j),d:peak(d,i,j),q:peak(q,i,j),integ:peak(integ,i,j),torque:peak(torque,i,j)});
      if(rows.length>1000)throw Error("阶段变动过多，请截取单次试验");
      if(code!==64||!i||gap(i)||![62,63].includes(stage[i-1]))continue;
      let k=i;
      while(k<n&&(raw[k]===64||raw[k]===65)&&!gap(k))k++;
      const end=k===n?"录波结束":gap(k)?"时间断点":stage[k]===66||stage[k]>=71?names[stage[k]-60]:raw[k]<0?"参考无效":names[stage[k]-60];
      if(k>i)events.push(handoffMetrics(t,rpm,target,i,k,true,end));
    }
    if(invalid)notes.push("编码器无效 "+invalid+" 帧，电流表保留，切换测速不跨越无效帧。");
    if(stage.includes(66))notes.push("检测到反馈保护停机，请核对失锁、持续掉速或交接超时。");
    if(!events.length)notes.push("没有连续有效的强拖 → 交接边界，请从切入前开始录波。");
    notes.push("CH10 是观测转子系转矩电流投影，单位 A。强拖期仅供参考，不能当作轴端力矩。");
    return {group:13,n,rows,events,faults,notes};
  }

  // 组 5 的观测角与编码器角独立采样。只比较有效的同步帧，不跨阶段或断点拼接。
  function smoReport(c){
    const [t,obs,enc,delta,speed,ref,emf,stage,quality,reacq]=c;
    const n=t.length,turn=2*Math.PI,deg=180/Math.PI;
    const phase={50:"停机 / 校零",51:"I/F 强拖",52:"SMO 接管",53:"编码器对照",54:"观测关闭",55:"其他模式"};
    const rows=[],notes=[],transitions=[],events=[],spectra=[];
    let stationary=0;
    let skipped=0,invalid=0,used=0;
    if(c.length!==13||stage.some(x=>!Object.hasOwn(phase,x)))
      throw Error("组 5 控制阶段无效。请使用 App 3.8.0～3.9.1 的组 5 录波，旧版 CH1 是 Park 角。");
    const gap=k=>t[k]<=t[k-1]||t[k]-t[k-1]>=.01;
    function measure(i,j,label){
      let sx=0,sy=0,ae=0,se=0,peak=0,mean=0,lock=0,events=0,e=0;
      const err=new Float64Array(j-i);
      for(let k=i;k<j;k++){
        const d=(obs[k]-enc[k])/turn;
        const rad=wrap(d)*turn, a=Math.abs(rad*deg), v=speed[k]-ref[k];
        if(obs[k]<0||obs[k]>turn+.00001||enc[k]<0||enc[k]>turn+.00001||
           Math.abs(delta[k])>Math.PI+.0001||Math.abs(wrap((rad-delta[k])/turn))>.0001)
          throw Error("电角差与 CH0、CH1 不符，请核对录波和通道顺序");
        sx+=Math.cos(rad);sy+=Math.sin(rad);ae+=a*a;err[k-i]=a;
        se+=v*v;peak=Math.max(peak,Math.abs(v));mean+=ref[k];
        e+=emf[k];lock=Math.max(lock,quality[k]);events=Math.max(events,reacq[k]);
      }
      const count=j-i;
      err.sort();
      rows.push({label,start:t[i],ms:(t[j-1]-t[i])*1000,count,
        bias:Math.hypot(sx,sy)<1e-6*count?null:Math.atan2(sy,sx)*deg,
        rms:Math.sqrt(ae/count),p95:err[Math.ceil(count*.95)-1],peak:err[count-1],
        speed:mean/count,speedRms:Math.sqrt(se/count),speedPeak:peak,emf:e/count,lock,events});
      if(label.endsWith("稳速")){
        const row=rows.at(-1),spec=smoOrders(c,i,j,row.speed,row.bias);
        if(spec)spectra.push({label,start:t[i],...spec});
      }
      if(rows.length>1000)throw Error("分段过多，请缩短录波或检查编码器链路");
    }
    for(let i=0,j;i<n;i=j){
      const code=stage[i];
      if(i&&!gap(i)&&stage[i-1]!==code&&(code===52||stage[i-1]===52))
        transitions.push({time:t[i],from:phase[stage[i-1]],to:phase[code]});
      if(transitions.length>1000)throw Error("切换过多，请截取单次试验");
      j=i+1;
      if(code<51||code>53){skipped++;continue;}
      if(enc[i]===-1||delta[i]===-4){invalid++;continue;}
      while(j<n&&stage[j]===code&&!gap(j)&&enc[j]!==-1&&delta[j]!==-4)j++;
      if(code===51){
        // 仅排除启动前缀的静止/低速对齐。已运行的切换掉速不应被剔除。
        let a=i;
        if(!i||gap(i)||![51,52].includes(stage[i-1])){
          let k=i;
          for(;k<j;k++){
            if(Math.abs(ref[k])<30)a=k+1;
            else if(t[k]-t[a]>=.05)break;
          }
          if(k===j&&a>i)a=j;
        }
        stationary+=a-i;used+=j-a;
        smoSegments(t,ref,a,j,"I/F",measure);
        continue;
      }
      used+=j-i;
      if(code===52&&i>0&&!gap(i)&&stage[i-1]===51){
        let k=i;
        while(k<j&&t[k]-t[i]<.2-1e-9)k++;
        measure(i,k,"接管后首 200 ms");
        const end=j===n?"录波结束":gap(j)?"时间断点":stage[j]===52?"参考无效":phase[stage[j]];
        events.push(handoffMetrics(t,ref,c[11],i,j,false,end));
        if(k<j)smoSegments(t,ref,k,j,"闭环后续",measure);
      }else if(code===52)smoSegments(t,ref,i,j,"SMO 接管",measure);
      else measure(i,j,phase[code]);
    }
    if(stationary)notes.push("已排除 "+stationary+" 帧启动静止及低速对齐，按实测转速幅值连续 50 ms 达到 30 RPM 估计运动起点。");
    notes.push("组 5 按 250 ms 均速块估计升降频和稳速。阶次按 4310 的 14 极对展开编码器电角，至少两整圈，幅值为同步单峰值。");
    if(events.length)notes.push("组 5 未记录最终指令。参考取首秒斜坡中持续 120 ms 不变的同向平台，不足时不报超调与恢复。");
    notes.push("角差为 SMO 减编码器，按最短电角差统计。偏置取圆周均值，P95 和峰值取绝对值。转速误差为估速减实测。");
    if(!rows.some(r=>r.label.startsWith("SMO 接管")||r.label==="接管后首 200 ms"||r.label.startsWith("闭环后续")))notes.push("没有可用的 SMO 接管段。请核对控制阶段及编码器反馈。");
    if(invalid)notes.push("已剔除 "+invalid+" 帧无效对照，请检查编码器健康状态与标定。");
    if(rows.some(r=>r.count<10))notes.push("部分片段少于 10 帧，统计值仅供定位瞬态。");
    return {group:5,n,rows,transitions,events,spectra,used,invalid,skipped,stationary,notes};
  }

  function analyze(c,group){
    const [t,r,v]=c,n=t.length;
    if(n<5||c.some(col=>col.length!==n||!col.every(Number.isFinite)))throw Error("记录过短、缺列或含有无效值");
    if(group===13)return handoffReport(c);
    if(group===5)return smoReport(c);
    if(group===12)return mitRuns(c);
    if(group===11)return position(c);
    if(group===10){
      const diagnosis=[],steps=[];
      for(let i=0,j;i<n;i=j){
        j=i+1;
        while(j<n&&t[j]>=t[j-1]&&t[j]-t[j-1]<.01&&[1,9,10,11].every(k=>c[k][i]===c[k][j]))j++;
        let a=i;while(a<j&&t[a]-t[i]<.5)a++;
        if(c[11][i]!==2||c[10][i]!==3)continue;
        if(![0,1].includes(c[9][i]))throw Error("编码器补偿开关无效");
        const feedback=c[5+c[9][i]];
        if(i&&r[i]!==r[i-1]&&t[i]>=t[i-1]&&t[i]-t[i-1]<.01&&
           [9,10,11].every(k=>c[k][i]===c[k][i-1])&&t[j-1]-t[i]>=.02){
          const m=step(t,feedback,i,j,r[i-1],r[i]);
          if(m)steps.push({...m,axis:"RPM"});
        }
        if(j-a>=10&&r[i]!==0){
          const raw=stats(c[5],a,j),fit=stats(c[6],a,j),angle=stats(c[7],a,j);
          diagnosis.push({t:t[a],rpm:r[i],on:c[9][i],raw:raw.sd,fit:fit.sd,span:angle.hi-angle.lo,
            acc:accuracy(t,feedback,c[8],a,j,r[i])});
        }
        if(steps.length+diagnosis.length>1000)throw Error("分段过多，请截取单次实验");
      }
      if(!diagnosis.length)throw Error("组 10 需有感速度运行稳态记录");
      return {group,n,diagnosis,steps,steady:[],pairs:[],notes:[]};
    }
    const sweep=group===3?bandwidth(c):null;
    if(sweep)return {group,n,steps:[],steady:[],pairs:[],notes:[],sweep};
    const steps=[],steady=[],cycles=[],notes=new Set();
    if(group===2){
      for(const q of [1,2]){
        let i=0;
        for(let j=1;j<=n;j++){
          if(j<n&&c[q][j]===c[q][i])continue;
          const m=step(t,c[q+4],i,j,c[q][i-1],c[q][i],true);
          if(m)steps.push({...m,axis:q===1?"Id":"Iq"});
          i=j;
        }
      }
      if(!steps.length)throw Error("没有完整的电流指令阶跃");
      return {group,n,steps,steady,pairs:[],notes:["捕获元数据  "+fmt(c[11][0])+" Hz · 阻尼"+(c[10][0]?"开":"关")+" · 齿槽"+(c[9][0]?"开":"关")]};
    }
    const flags=group===9?[7,8,11]:[11];
    const config=group===9?flags:[7,8,10,11,12];
    const changed=k=>config.some(col=>c[col][k]!==c[col][k-1]);
    const broken=k=>t[k]-t[k-1]>.01||t[k]<t[k-1];
    let i=0;
    for(let j=1;j<=n;j++){
      if(j<n&&r[j]===r[i]&&!changed(j)&&!broken(j))continue;
      if(i&&broken(i))notes.add("时间断点已分段，未跨段计算阶跃");
      if(flags.some(k=>![0,1].includes(c[k][i])))throw Error("开关或使能列无效，请核对上报组");
      if(group===9||c[11][i]===1){
        if(i&&!broken(i)&&!changed(i)&&r[i]!==r[i-1]){
          const m=step(t,v,i,j,r[i-1],r[i]);
          if(m&&t[j-1]-t[i]>=.02)steps.push({...m,axis:"RPM"});
        }
        let k=i;
        while(k<j&&t[k]-t[i]<.5)k++;
        if(r[i]&&j-k>=5){
          const st=stats(v,k,j);
          const row={rpm:r[i],start:t[k],...st,acc:accuracy(t,v,c[5],k,j,r[i])};
          if(group===3)row.settings=config.map(a=>c[a][i]).join("/");
          if(group===9){
            Object.assign(row,{on:c[7][i],valid:c[8][i],damping:c[11][i],comp:1000*stats(c[6],k,j).sd});
            if(!row.valid)notes.add("齿槽表无效段不参与对照");
          }
          try{
            if(Math.abs(st.mean/r[i]-1)>.15)throw Error("均速偏差超过 15%");
            Object.assign(row,spectrum(c,k,j,group));
          }catch(e){row.issue=e.message;notes.add(e.message);}
          steady.push(row);
          if(group===9&&row.features){
            const wave=model.sample(c,k,j,row);
            if(wave)cycles.push(wave);
          }
        }
      }
      i=j;
      if(steps.length+steady.length>1000)throw Error("分段过多，请截取单次实验");
    }
    if(!steps.length&&!steady.length)throw Error("没有完整的阶跃或稳速段，请检查组号和采集时间");
    return {group,n,steps,steady,cycles,fit:model.identify(cycles),pairs:group===9?pairs(steady):[],notes:[...notes]};
  }
  function csv(text){
    const lines=text.replace(/^\uFEFF/,"").trim().split(/\r?\n/);
    const h=lines.shift().split(",").map(s=>s.trim().replace(/^"|"$/g,""));
    let group;
    if(h[0]==="time_ms"&&h.join(",")==="time_ms,Id_cmd_A,Iq_cmd_A,Id_ref_A,Iq_ref_A,Id_A,Iq_A,Ud_V,Uq_V,cog_en,damping_en,bw_Hz,Kp,KiTs")group=2;
    else if(h[0]==="time_s"&&h[1]?.includes("目标转速")&&h[2]?.includes("实测转速")){
      if(h.length===13&&h[3].includes("实际给定转速")&&h[11].includes("速度外环"))group=3;
      if((h.length===13||(h.length===14&&h[13]==="ref_angle_rad"))&&h[3].includes("机械角")&&h[6].includes("补偿")&&h[7].includes("齿槽开关"))group=9;
    }
    if(h.length===13&&h[0]==="time_s"&&h[2].includes("原始机械角")&&h[6].includes("修正转速"))group=10;
    if(h.length===13&&h[0]==="time_s"&&h[1].includes("目标位置")&&h[2].includes("规划位置")&&h[12].includes("位置状态"))group=11;
    if(h.length===13&&h[0]==="time_s"&&h[1].includes("目标位置")&&h[2].includes("反馈位置")&&
       h[8].includes("请求力矩")&&h[11].includes("力矩常数")&&h[12].includes("MIT 阶段"))group=12;
    if(h[0]==="time_s"&&h.length===13){
      if(h[1].includes("无感目标转速")&&h[11].includes("转矩电流投影")&&h[12].includes("无感交接阶段"))group=13;
      if(h[2].includes("Park实际电角度")||h[3].includes("SMO闭环转速差"))
        throw Error("旧组 5 的 CH1 为 Park 角，无法还原编码器实测电角度。请用 3.9.1 重录。");
      if(h[1].includes("SMO观测电角度")&&h[2].includes("编码器实测电角度")&&
         h[3].includes("最短电角差")&&h[7].includes("SMO控制阶段"))group=5;
    }
    if(!group)throw Error("请选择默认通道名的滑模观测、无感交接、MIT 阻抗、位置诊断、速度环、齿槽对照、编码器诊断或 20 kHz 阶跃 CSV");
    const c=h.map(()=>new Float64Array(lines.length));
    for(let k=0;k<lines.length;k++){
      const cells=lines[k].split(",");
      if(cells.length!==h.length||cells.some(s=>!s.trim()))throw Error("第 "+(k+2)+" 行缺列或为空");
      for(let i=0;i<h.length;i++)c[i][k]=Number(cells[i]);
      if(group===2){
        c[0][k]/=1000;
        if(k&&Math.abs(c[0][k]-c[0][k-1]-.00005)>1e-7)throw Error("20 kHz 时间不连续");
      }
    }
    return analyze(c,group);
  }
  function snapshot(buf){
    const [group,partial]=new Uint32Array(buf,0,2),n=(buf.byteLength-8)/56;
    if(![3,5,9,10,11,12,13].includes(group)||!Number.isInteger(n))throw Error("缓冲区格式错误");
    const cols=[new Float64Array(buf,8,n)];
    for(let k=0;k<12;k++)cols.push(new Float32Array(buf,8+n*(8+4*k),n));
    const result=analyze(cols,group);
    if(partial)result.notes.push("只分析当前连续段，最多最近 60 万帧");
    return result;
  }
  // Pair only segments with matching recorded conditions. Never stitch signals
  // at file boundaries or infer a step across independent experiments.
  function compare(rows,group,direction){
    const pending=new Map(),out=[];
    for(const r of rows){
      if(!r.acc||(group===9&&(!r.valid||!r.features)))continue;
      const flag=direction?+(r.rpm<0):r.on;
      if(flag==null)continue;
      const key=[direction?Math.abs(r.rpm):r.rpm,direction?r.on:"",r.damping,r.settings].join("/");
      const p=pending.get(key);
      if(!p||p.flag===flag){pending.set(key,{flag,r});continue;}
      const [a,b]=flag?[p.r,r]:[r,p.r];
      out.push({a,b});
      pending.delete(key);
    }
    return out;
  }
  function merge(list){
    if(list.length===1)return list[0];
    const group=list[0]?.group;
    if(![3,9,10].includes(group)||list.some(r=>r.group!==group||r.sweep))
      throw Error("多文件对照请使用同组的稳态 CSV，扫频及电流阶跃请单独打开");
    const collect=k=>list.flatMap((r,i)=>(r[k]||[]).map(row=>({...row,file:i+1})));
    const steady=collect("steady"),cycles=collect("cycles");
    const result={group,n:list.reduce((v,r)=>v+r.n,0),steps:collect("steps"),steady,
      pairs:group===9?pairs(steady):[],notes:[...new Set(list.flatMap(r=>r.notes))]};
    if(group===9)Object.assign(result,{cycles,fit:model.identify(cycles)});
    if(group===10)result.diagnosis=collect("diagnosis");
    return result;
  }
  const api={trace,summary,analyze,csv,snapshot,fmt,bandwidth,design,compare,merge};
  if(typeof module!=="undefined")module.exports=api;
  else if(typeof document!=="undefined")root.MotorAnalysis=api;
  else root.onmessage=async({data})=>{
    try{
      if(data.files){
        const list=[];
        for(const f of data.files)list.push(csv(await f.text()));
        root.postMessage(merge(list));
      }else root.postMessage(data.file?csv(await data.file.text()):snapshot(data.buf));
    }
    catch(e){root.postMessage({error:e.message});}
  };
})(globalThis);

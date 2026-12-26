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
      let a=0,b=0,d=0,e=0,n=0;
      for(let p=i;p<=j;p++){
        const dt=t[p]-t[i];
        if(dt<.2||dt>=1.7)continue;
        const s=Math.sin(tau*f*dt),co=Math.cos(tau*f*dt);
        a+=(ref[p]-400)*s;b+=(ref[p]-400)*co;
        d+=(v[p]-400)*s;e+=(v[p]-400)*co;n++;
      }
      const amp=Math.hypot(a,b)*2/n;
      if(n<1500||!(amp>=18&&amp<=22))return;
      const gain=Math.hypot(d,e)/Math.hypot(a,b);
      tones.push({hz:f,gain,db:20*Math.log10(gain),phase:Math.atan2(e*a-d*b,d*a+e*b)*180/Math.PI,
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
    let hz=null;
    const complete=rows.length===plan.length&&rows.every((r,i)=>r.hz===plan[i]&&
      r.config===rows[0].config&&Math.abs(r.t-rows[0].t-i*2)<.05);
    if(complete){
      for(let i=1;i<rows.length;i++){
        const a=rows[i-1],b=rows[i];
        if(a.db>-3.0103&&b.db<=-3.0103){
          hz=a.hz+(b.hz-a.hz)*(-3.0103-a.db)/(b.db-a.db);break;
        }
      }
    }
    return {rows,hz,complete};
  }
  function analyze(c,group){
    const [t,r,v]=c,n=t.length;
    if(n<5||c.some(col=>col.length!==n||!col.every(Number.isFinite)))throw Error("记录过短、缺列或含有无效值");
    if(group===10){
      const diagnosis=[];
      for(let i=0,j;i<n;i=j){
        j=i+1;
        while(j<n&&t[j]>=t[j-1]&&t[j]-t[j-1]<.01&&[1,9,10,11].every(k=>c[k][i]===c[k][j]))j++;
        let a=i;while(a<j&&t[a]-t[i]<.5)a++;
        if(j-a>=10&&c[11][i]===2&&r[i]!==0&&c[10][i]===3){
          const raw=stats(c[5],a,j),fit=stats(c[6],a,j),angle=stats(c[7],a,j);
          diagnosis.push({t:t[a],rpm:r[i],on:c[9][i],raw:raw.sd,fit:fit.sd,span:angle.hi-angle.lo});
        }
      }
      if(!diagnosis.length)throw Error("组 10 需有感速度运行稳态记录");
      return {group,n,diagnosis,steps:[],steady:[],pairs:[],notes:[]};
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
          const row={rpm:r[i],start:t[k],...st};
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
    if(!group)throw Error("请选择默认通道名的速度环、齿槽对照、编码器诊断或 20 kHz 阶跃 CSV");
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
    if(![3,9,10].includes(group)||!Number.isInteger(n))throw Error("缓冲区格式错误");
    const cols=[new Float64Array(buf,8,n)];
    for(let k=0;k<12;k++)cols.push(new Float32Array(buf,8+n*(8+4*k),n));
    const result=analyze(cols,group);
    if(partial)result.notes.push("只分析当前连续段，最多最近 60 万帧");
    return result;
  }
  const api={trace,summary,analyze,csv,snapshot,fmt,bandwidth};
  if(typeof module!=="undefined")module.exports=api;
  else if(typeof document!=="undefined")root.MotorAnalysis=api;
  else root.onmessage=async({data})=>{
    try{root.postMessage(data.file?csv(await data.file.text()):snapshot(data.buf));}
    catch(e){root.postMessage({error:e.message});}
  };
})(globalThis);

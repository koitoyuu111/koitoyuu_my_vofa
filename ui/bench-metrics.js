// 只解释本轮实验数据。运动和写入由外部控制器管理，这里不访问设备。
(function(root){
  "use strict";
  const M=typeof module!=="undefined"?require("./motor-analysis.js"):root.MotorAnalysis;
  const f=M.fmt;
  const mean=values=>values.every(Number.isFinite)?values.reduce((a,b)=>a+b,0)/values.length:null;
  const change=(before,after)=>before>1e-6?f(100*(1-after/before),1):"—";
  function check(ok,msg){if(!ok)throw Error(msg);}

  function current(z){
    let steps;
    if(z.group===2)steps=z.steps;
    else{
      check(z.hz===20000&&z.rows?.length===192&&Number.isInteger(z.trigger)&&z.trigger>0&&z.trigger<192&&
        z.rows.every(r=>r.length===8&&r.every(Number.isFinite)),"需要完整的 20 kHz、192 拍板载捕获");
      steps=[];
      for(const q of [0,1]){
        const m=M.trace(z,q);
        if(m)steps.push({...m,axis:q?"Iq":"Id"});
      }
    }
    check(steps?.length===1,"请捕获单轴、单次有效电流阶跃");
    const m=steps[0];
    check(m.rise>=.1,"未完整跨越 10%～90% 或上升段不足两个采样周期，无法估算带宽");
    // 一阶系统阶跃响应 t90−t10 = τ ln(9)，rise 的单位为 ms。
    const hz=1000*Math.log(9)/(2*Math.PI*m.rise);
    const notes=["以指令幅度计算 10%～90% 时间，按一阶响应折算带宽。包含参考滤波和延迟影响，不能代替扫频实测。"];
    if(z.flags&2)notes.push("捕获时参考阻尼开启，估值包括指令平滑。");
    if(m.settle==null||m.over>10)notes.push("存在明显超调或未持续进入 ±5% 误差带，一阶估算仅供参考。");
    return {title:"电流阶跃 · 等效带宽约 "+f(hz,1)+" Hz",
      headers:["指令 A","10–90% ms","等效 Hz","设定 Hz","超调 %","±5% ms","末差 mA"],
      rows:[[m.axis+" "+f(m.from,3)+" → "+f(m.to,3),f(m.rise,3),f(hz,1),f(z.bw),f(m.over),
        f(m.settle,3),f(m.error==null?null:m.error*1000)]],notes};
  }

  function speed(z){
    const s=z.sweep;
    check(s?.complete&&s.rows.every(r=>Number.isFinite(r.db)),"未获得完整有效的 14 档扫频，请检查限流、采样断点及参数变化");
    const title=Number.isFinite(s.hz)?"速度闭环 · −3 dB 带宽 "+f(s.hz)+" Hz":"速度闭环 · 10～140 Hz 内未找到 −3 dB 下降交点";
    return {title,headers:["频率 Hz","给定幅值 RPM","幅值比","增益 dB","相位 °"],
      rows:s.rows.map(r=>[f(r.hz),f(r.amp),f(r.gain,4),f(r.db),f(r.phase)]),
      notes:["组 3 实际给定至编码器滤波转速。逐档同步解调，在单位增益的 −3.01 dB 交点插值。"]};
  }

  function compare(list,cog){
    const group=cog?9:10,z=M.merge(list);
    const rows=cog?z.steady:z.diagnosis;
    // 组 10 关闭补偿也上报候选值。单窗比较不能当作真实开关实验。
    if(!cog&&new Set(rows.map(r=>r.on)).size===1){
      const usable=rows.filter(r=>r.span>0||r.raw!==r.fit);
      check(usable.length,"没有可分辨的修正信号，请核对编码器拟合及方向");
      return {title:"编码器补偿 · 同窗预览",
        headers:["目标 RPM","开关","原始 σ RPM","修正 σ RPM","σ 降幅 %","角修正峰峰 °"],
        rows:usable.map(r=>[f(r.rpm),r.on?"开":"关",f(r.raw,3),f(r.fit,3),change(r.raw,r.fit),f(r.span,5)]),
        notes:["同一时段比较原始和修正测速，不代表切换闭环后的实际效果。仅凭板载编码器无法验证绝对精度。"]};
    }
    const pairs=M.compare(rows,group,false);
    check(pairs.length,cog?"组 9 需要同速、同向、同阻尼、有效齿槽表的开关对照，跳过前 0.5 s 后各留两整圈":"组 10 缺少同方向同转速的开关对照");
    const notes=["各段略过前 0.5 s。降幅为（关 − 开）/ 关，负值表示增大。请核对负载和带宽相同。"];
    if(cog&&pairs.some(p=>p.b.comp<1e-5))notes.push("开关已打开但补偿电流几乎无波动，请核对补偿强度与齿槽表。");
    if(!cog)notes.push("关取原始测速，开取修正测速。板载测速变化无法单独证明真实轴速改善。");
    return {title:cog?"齿槽补偿 · 开关对照":"编码器测速补偿 · 开关对照",
      headers:["目标 RPM","关 σ RPM","开 σ RPM","σ 降幅 %","关峰偏 RPM","开峰偏 RPM","峰偏降幅 %",cog?"补偿 σ mA":"Iq σ 降幅 %"],
      rows:pairs.map(({a,b})=>{
        const off=cog?a.sd:a.raw,on=cog?b.sd:b.fit;
        return [f(a.rpm),f(off,3),f(on,3),change(off,on),f(a.acc.peak,3),f(b.acc.peak,3),change(a.acc.peak,b.acc.peak),
          cog?f(b.comp):change(a.acc.iqSd,b.acc.iqSd)];
      }),notes};
  }

  // 复用位置组动作边界，仅在有原始样本时补算更严格的 ±0.05°。
  function fineBand(data,z){
    const t=new Float64Array(data,8,z.n);
    const channel=k=>new Float32Array(data,8+z.n*(8+4*k),z.n);
    const state=channel(11),goal=channel(0),error=channel(4);
    let j=0;
    for(const m of z.moves){
      while(j<t.length&&t[j]!==m.t)j++;
      const a=j;
      let inside=a;
      while(j<t.length&&state[j]>=1&&state[j]<=5&&goal[j]===m.target&&
          (j===a||t[j]>t[j-1]&&t[j]-t[j-1]<.01)){
        if(Math.abs(error[j])>.05)inside=j+1;
        j++;
      }
      m.fine=inside<j&&t[j-1]-t[inside]>=.05?(t[inside]-m.t)*1000:null;
    }
  }

  function position(runs,ff){
    const parts=[];
    for(const {data,ff:value} of runs){
      const z=read(data,11);
      check(!z.faults.length,"检测到位置保护码 "+z.faults[0]?.code+"，请先核对故障");
      const values=ff&&Array.isArray(value)?value:[value];
      check(z.moves.length===6*values.length&&z.moves.every(m=>m.hold!=null),
        "位置试验需要每档三次完整往返，请保留首次运动前的到位段和最后一次到位");
      if(data instanceof ArrayBuffer)fineBand(data,z);
      values.forEach((v,i)=>parts.push({v,moves:z.moves.slice(i*6,i*6+6)}));
    }
    const first=parts[0].moves;
    if(ff)check(parts.length>=2&&parts.every(p=>Number.isFinite(p.v)&&p.v>=0&&p.v<=1)&&
      new Set(parts.map(p=>p.v)).size===parts.length,"需要至少两个不同的前馈设定值（0～1）");
    const span=first[1].target-first[0].target;
    for(const {moves} of parts){
      check(Math.abs(span)>.001&&moves.every((m,i)=>Math.abs(m.target-moves[i%2].target)<.01)&&
        Math.abs(moves[1].target-moves[0].target-span)<.01,"往返目标或方向不一致，无法对照");
    }
    const fine=first[0].fine!==undefined;
    const notes=["从目标切换计时。稳定时间要求保持在误差带至段末且至少 50 ms。到位时间按固件状态 5 计算。"];
    if(ff){
      notes.push("按测试设定顺序，每档六段。跟随峰值、稳定与到位时间取均值，超调和电流取最大值。");
      return {title:"位置环 · 速度前馈对照",
        headers:["前馈","行程 °","跟随峰值 °","最大超调 °",fine?"±0.05° ms":"±0.1° ms","到位 ms","峰值 Iq A"],
        rows:parts.map(({v,moves})=>[f(v,3),f(Math.abs(span)),f(mean(moves.map(m=>m.peak)),3),
          f(Math.max(...moves.map(m=>m.over)),4),f(mean(moves.map(m=>fine?m.fine:m.settle[0])),1),
          f(mean(moves.map(m=>m.hold)),1),f(Math.max(...moves.map(m=>m.imax)),4)]),notes};
    }
    return {title:"位置环 · 三次往返",
      headers:["段","目标 °","跟随峰值 °","超调 °",fine?"±0.05° ms":"±0.1° ms","到位 ms","末差 °","峰值 Iq A"],
      rows:first.map((m,i)=>[String(i+1),f(m.target,3),f(m.peak,3),f(m.over,4),f(fine?m.fine:m.settle[0],1),
        f(m.hold,1),f(m.error,4),f(m.imax,4)]),notes};
  }

  function read(data,group){
    const z=data instanceof ArrayBuffer?M.snapshot(data):data;
    check(z?.group===group,"录波组不匹配，需要组 "+group);
    return z;
  }

  // 每个 run 只包含本次实验。快照原样来自 motor_snapshot，电流来自 current_trace。
  function analyze(kind,runs){
    if(!Array.isArray(runs))runs=[runs];
    check(runs.length&&runs.every(run=>run?.data),"本轮没有有效测试数据");
    if(["current","speed","position"].includes(kind))check(runs.length===1,"请仅提供一次完整测试");
    switch(kind){
      case "current":return current(runs[0].data);
      case "speed":return speed(read(runs[0].data,3));
      case "encoder":return compare(runs.map(r=>read(r.data,10)),false);
      case "cog":return compare(runs.map(r=>read(r.data,9)),true);
      case "position":case "ff":return position(runs,kind==="ff");
      default:throw Error("未知测试类型");
    }
  }

  if(typeof module!=="undefined")module.exports={analyze};
  else root.BenchMetrics={analyze};
})(globalThis);

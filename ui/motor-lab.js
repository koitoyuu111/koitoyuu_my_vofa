// Offline analysis with a separate opt-in encoder board panel.
(function(){
  const {fmt}=window.MotorAnalysis;
  const dialog=document.createElement("dialog");
  dialog.id="motorLab";
  dialog.innerHTML='<div class="ml-head"><strong>4310　性能分析</strong><button class="btn" data-encoder>编码器辨识</button><button class="btn" data-buffer>读取当前组</button><button class="btn btn-primary" data-file>选择 CSV</button><input hidden type="file" accept=".csv"><button class="btn" data-copy disabled>复制表格</button><button class="btn" data-close>关闭</button></div>'+
    '<div class="ml-status" role="status">离线分析 · 保留工作台数据</div><div class="ml-body"></div>';
  document.body.append(dialog);
  const get=s=>dialog.querySelector(s),status=get(".ml-status"),body=get(".ml-body"),input=get("input");
  const add=(tag,text,parent=body)=>{
    const e=document.createElement(tag);e.textContent=text;parent.append(e);return e;
  };
  const f=x=>fmt(x,2),pct=x=>Number.isFinite(x)?f(x)+"%":"—";
  let report="",worker,request=0;
  input.multiple=true;
  get(".ml-head").style.flexWrap="wrap";
  get(".ml-head").style.flexShrink="0";
  // Both drawers stay available while reviewing a file. Closing the test
  // invalidates the last board read; analysis and PI design never send commands.
  const settings=document.createElement("div");
  settings.style.cssText="padding:6px 18px;display:none;max-height:34vh;overflow:auto;border-bottom:1px solid var(--border)";
  status.before(settings);
  const row=parent=>{
    const x=add("div","",parent);
    x.style.cssText="display:flex;align-items:center;gap:10px 14px;flex-wrap:wrap;font-size:12px;margin:6px 0";
    return x;
  };
  function number(parent,title,value,min,max){
    const l=add("label",title+" ",parent),field=add("input","",l);
    field.type="number";field.step="any";field.min=min;field.max=max;field.value=value;
    field.style.cssText="width:84px;padding:4px;font:12px var(--code);background:var(--sheet);color:var(--ink);border:1px solid var(--border-strong);border-radius:4px";
    return field;
  }
  function drawer(label){
    const btn=document.createElement("button");
    btn.className="btn";btn.textContent=label;
    get("[data-encoder]").before(btn);
    const box=add("div","",settings);
    box.hidden=true;
    btn.onclick=()=>{
      const open=box.hidden;
      for(const e of settings.children)e.hidden=true;
      box.hidden=!open;
      settings.style.display=open?"block":"none";
      settings.scrollTop=0;
    };
    return box;
  }
  function planner(){
    const box=drawer("带宽设计"),fields=row(box);
    const target=number(fields,"目标穿越 Hz",50,1,1000);
    const gain=number(fields,"机械增益 RPM/(A·s)",100000,1,1e9);
    const fc=number(fields,"测速低通 Hz",280,50,2000);
    const current=number(fields,"电流带宽 Hz",800,20,2000);
    const alt=row(box);
    const beta=number(alt,"指令权重 β",.85,0,1);
    const kt=number(alt,"或 Kt (N·m/A)","",0,1000);
    const inertia=number(alt,"总惯量 J (kg·m²)","",0,1000);
    const result=add("p","",box);
    result.setAttribute("role","status");
    add("p","只读估算 · 一阶电流环、惯量积分与二阶测速低通模型。沿用扫频记录或默认 PI 零点。β 仅影响指令跟踪。模型未包含传输延迟和饱和。请通过实测验证，不自动写入。",box);
    let sweep;
    const update=()=>{
      const altGain=!!(kt.value||inertia.value);
      gain.disabled=altGain;
      try{
        const rec=sweep?.rows[0];
        const d=window.MotorAnalysis.design({target:target.valueAsNumber,fc:fc.valueAsNumber,current:current.valueAsNumber,
          kp:rec?.kp,ki:rec?.ki,beta:beta.valueAsNumber,gain:gain.valueAsNumber,...altGain?{kt:kt.valueAsNumber,inertia:inertia.valueAsNumber}:{}});
        result.textContent="参考 Kp "+fmt(d.kp,7)+"   Ki "+fmt(d.ki,6)+"   零点 "+f(d.zeroHz)+" Hz   模型闭环带宽 "+f(d.bandwidth)+" Hz   机械增益 "+f(d.gain)+
          (rec?"   ｜   记录 Kp "+fmt(rec.kp,7)+"   Ki "+fmt(rec.ki,6):"   ｜   默认 Kp 0.003   Ki 0.16");
      }catch(e){result.textContent=e.message;}
      const summary=get("[data-crossover]");
      const value=target.valueAsNumber;
      if(summary)summary.textContent=compareText(sweep,value);
    };
    box.oninput=update;
    const compareText=(s,v)=>!s||s.crossover==null?"穿越估算缺少有效 0 dB 交点。":
      "开环穿越估计 "+f(s.crossover)+" Hz"+(v>0?"　·　对目标 "+f(v)+" Hz 偏差 "+f(s.crossover-v)+" Hz（"+pct(100*(s.crossover/v-1))+"）":"");
    update();
    return s=>{
      sweep=s;
      if(s?.rows[0]?.fc>0)fc.value=s.rows[0].fc;
      update();
      return compareText(s,target.valueAsNumber);
    };
  }
  const plan=planner();
  function cogPanel(){
    const box=drawer("齿槽调节");
    const fields=row(box);
    const ratio=number(fields,"比例 %",100,0,100);
    const delay=number(fields,"延迟补偿 μs",420,0,1000);
    ratio.step="0.1";delay.step="1";
    const read=add("button","读取板端",fields),apply=add("button","应用到 RAM",fields);
    read.className=apply.className="btn";
    const line=add("p","",box),msg=add("p","",box);
    msg.setAttribute("role","status");
    add("p","需 USB JustFloat 和 3.4.0 固件。停机读取后调整。此操作不启动电机，不保存到 Flash。齿槽开关仍由工作区单独控制。",box);
    let epoch=null,busy=false,board=null;
    function paint(){
      line.textContent=epoch==null?"未连接 USB JustFloat":!board?"尚未读取本次连接":
        [(board.stopped?"已停机":"不可修改"),board.valid?"齿槽表有效":"齿槽表无效",board.enabled?"开关开":"开关关",
          "板端比例 "+pct(board.ratio*100),"延迟 "+f(board.delayUs)+" μs","摩擦半差 "+f(board.frictionMa)+" mA"].join("　·　");
      read.disabled=busy||epoch==null;
      ratio.disabled=delay.disabled=busy||!board?.stopped;
      apply.disabled=read.disabled||ratio.disabled||!ratio.value||!delay.value||!ratio.validity.valid||!delay.validity.valid;
    }
    async function access(write){
      const ep=epoch,prev=board;
      if(ep==null||busy||(write&&apply.disabled))return;
      const values=write?[ratio.valueAsNumber/100,delay.valueAsNumber]:[];
      if(write&&!window.confirm("停机后将齿槽补偿调为 "+pct(100*values[0])+"、延迟 "+f(values[1])+" μs？仅更新 RAM。"))return;
      busy=true;paint();msg.textContent="正在核对板端…";
      try{
        const x=await window.__TAURI__.core.invoke("encoder_fit",{epoch:ep,action:write?"cogApply":"cogRead",expected:prev?.tag??0,values,confirmed:write});
        if(ep!==epoch)return;
        if(![30400,30500,30501,30600,30700,30800,30900,30901].includes(x?.version)||!Number.isInteger(x.tag)||!Number.isFinite(x.ratio)||!Number.isFinite(x.delayUs))
          throw Error("请核对固件版本和板端回读");
        if(write&&(Math.abs(x.ratio-values[0])>1e-5||Math.abs(x.delayUs-values[1])>.01))
          throw Error("读回值与设定不一致，请重新读取");
        board=x;ratio.value=+(100*x.ratio).toFixed(4);delay.value=+x.delayUs.toFixed(3);
        msg.textContent=write?"已应用并校对回读":"读取完成";
      }catch(e){if(ep===epoch){board=null;msg.textContent=String(e);}}
      finally{busy=false;paint();}
    }
    read.onclick=()=>access(false);apply.onclick=()=>access(true);fields.oninput=paint;
    const clear=()=>{board=null;msg.textContent="";paint();};
    dialog.addEventListener("close",clear);
    paint();
    window.CogLab={link(ep){if(ep!==epoch){epoch=ep;clear();}}};
  }
  cogPanel();
  function perf(z){
    const rows=z.diagnosis||z.steady;
    if(!rows.length)return;
    const stamp=r=>(r.file?"#"+r.file+" · ":"")+f(r.t??r.start);
    const mode=r=>z.group===3?"CH1":z.group===10?(r.on?"开 CH5":"关 CH4"):(r.valid?r.on?"开":"关":"表无效")+" / "+(r.damping?"开":"关");
    table("稳态峰偏　·　反馈减目标 / RPM",["目标",z.group===9?"齿槽 / 阻尼":"反馈","起点 s","最小偏差","最大偏差","绝对峰值","峰偏率","P99.9","容差 ±","带内占比","Iq σ mA"],
      rows.map(r=>{
        const a=r.acc;
        return [f(r.rpm),mode(r),stamp(r),f(a.min),f(a.max),f(a.peak),pct(a.percent),f(a.p999),fmt(a.band,3),fmt(a.coverage,4)+"%",f(a.iqSd)];
      }));
    add("p","跳过每段前 0.5 s。按全段原始样本计算，P99.9 为绝对偏差的第 99.9 百分位。峰偏率和 ±0.5% 容差以目标绝对值为基准。零速不参与。");
    const plots=row(body),sel=add("select","",plots);
    sel.className="btn";
    sel.setAttribute("aria-label","稳态误差带区间");
    for(const r of rows)add("option",r.rpm+" RPM · "+mode(r)+" · "+stamp(r)+" s",sel);
    const legend=add("span","",plots),plot=add("div","");
    function draw(){
      const a=rows[sel.selectedIndex].acc;
      legend.textContent="绿色 ±"+fmt(a.band,3)+" RPM　·　"+a.n.toLocaleString()+" 点　·　红色超差";
      const h=Math.max(a.band*1.25,a.peak*1.08),y=v=>77-62*v/h,x=v=>62+813*v/Math.max(.001,a.lengthMs);
      let s='<svg role="img" aria-label="稳态偏差包络，横轴毫秒，纵轴 RPM" viewBox="0 0 890 175" style="width:100%;display:block">';
      s+='<rect x="62" y="'+y(a.band)+'" width="813" height="'+(y(-a.band)-y(a.band))+'" fill="#19a26e" opacity=".2"/>';
      for(const v of [-h,0,h])s+='<path d="M62 '+y(v)+'H875" stroke="currentColor" opacity=".2"/><text font-size="12" x="56" y="'+(4+y(v))+'" text-anchor="end" fill="currentColor">'+fmt(v,3)+'</text>';
      for(const [dt,lo,hi] of a.envelope){
        s+='<path stroke-width="1.6" stroke="'+(Math.max(Math.abs(hi),Math.abs(lo))>a.band?"#d26a38":"#168978")+'" d="M'+x(dt)+' '+y(hi)+'V'+(y(lo)+.9)+'"><title>'+f(dt)+' ms · '+f(lo)+' ~ '+f(hi)+' RPM</title></path>';
      }
      for(let i=0;i<=4;i++)s+='<text font-size="12" x="'+(62+i*813/4)+'" fill="currentColor" text-anchor="'+(i===4?"end":i?"middle":"start")+'" y="164">'+f(a.lengthMs*i/4)+' ms</text>';
      plot.innerHTML=s+'</svg>';
    }
    sel.onchange=draw;draw();
    const compare=(direction)=>{
      const pairs=window.MotorAnalysis.compare(rows,z.group,direction);
      if(!pairs.length)return;
      const label=direction?"正 / 反":"关 / 开";
      table((direction?"正反转一致性":z.group===9?"抗齿槽开关":"编码器开关")+"　·　"+label,
        ["目标 RPM","状态","起点 s","峰偏 RPM","峰偏率","带内占比","Iq σ mA","峰偏变化 RPM","Iq σ 变化 mA"],
        pairs.map(({a,b})=>{
          const both=fn=>fn(a)+" / "+fn(b);
          return [direction?Math.abs(a.rpm):a.rpm,direction?mode(a):both(mode),both(stamp),
            both(r=>f(r.acc.peak)),both(r=>pct(r.acc.percent)),both(r=>fmt(r.acc.coverage,4)+"%"),both(r=>f(r.acc.iqSd)),
            f(b.acc.peak-a.acc.peak),f(b.acc.iqSd-a.acc.iqSd)];
        }));
      add("p","变化量 = "+(direction?"反转 − 正转":"开启 − 关闭")+"。请核对相同负载、带宽、采集时长和未记录的开关状态。");
    };
    if(z.group!==3)compare(false);
    compare(true);
  }
  function table(title,headers,rows){
    add("h3",title);
    const wrap=add("div","");wrap.className="ml-table";
    const t=add("table","",wrap);
    const header=add("tr","",add("thead","",t));
    headers.forEach(h=>add("th",h,header));
    const content=add("tbody","",t);
    for(const row of rows){
      const tr=add("tr","",content);
      row.forEach(x=>add("td",x,tr));
    }
    report+="\n"+title+"\n"+[headers,...rows].map(row=>row.join("\t")).join("\n")+"\n";
  }
  function instructions(){
    add("h3","阶跃响应");
    add("p","电流组读回 20 kHz 捕获后，曲线下方自动显示指标。这里也可打开已保存的阶跃 CSV。");
    add("h3","滑模观测对照");
    add("p","组 5 查看电角差、机械阶次与接管瞬态，组 13 查看交接阶段、转矩电流和速度积分。可读取当前组或单份全通道 CSV。");
    add("h3","MIT 阻抗");
    add("p","读取组 12 或默认通道名 CSV，按阶段 3 分段查看目标、增益和各项峰值。");
    add("h3","位置伺服");
    add("p","组 11 先录一段保持，再发相对阶跃或三次往返。读取当前组或选择单份全通道位置诊断 CSV。");
    add("h3","速度与机械阶次");
    add("p","在 03 速度环、09 齿槽对照或 10 编码器诊断组读取当前段原始样本，或选择这些组默认通道名的全通道 CSV。每个转速保持 0.5 秒后至少再记录两整圈。");
    add("h3","抗齿槽对照");
    add("p","组 9 中保持同向、同速、同负载、同带宽及同阻尼，确认齿槽表有效。手动分别记录关和开，程序自动配对。分析不会改变电机状态。");
    add("p","可同时选择最多 8 份同组稳态 CSV。按文件顺序配对开关、正转和反转，比较 ±0.5% 容差、峰值与 Iq。扫频请单独打开。");
    add("p","组 9 可在末列附加独立、同步、同方向的机械角 ref_angle_rad（弧度）计算角误差。仅有板载编码器时提供阶次线索，不生成修正表。");
  }
  function render(z,name){
    body.replaceChildren();
    status.textContent=name+"　·　"+z.n.toLocaleString()+" 帧　·　"+({2:"电流阶跃",3:"速度环",5:"滑模观测",9:"齿槽对照",10:"编码器诊断",11:"位置诊断",12:"MIT 阻抗",13:"无感交接"})[z.group];
    report=status.textContent+"\n"+z.notes.join("\n")+"\n";
    window.EncoderLab.update(z);
    if(z.events?.length){
      table("接管瞬态　·　RPM / ms",["切入 s","入速","最低","掉速","参考","峰值","超调","恢复 ms","观察 ms","段尾"],
        z.events.map(r=>[fmt(r.start,4),f(r.entry),f(r.low),f(r.drop),f(r.target),f(r.high),pct(r.over),f(r.recovery),f(r.span),r.end]));
      add("p","沿切入方向计算。掉速取首 200 ms 相对入速的最大回落。峰值看首秒，恢复为极值后首次连续 100 ms 保持在参考 ±5% 内的起点。提前退出只统计已有帧。");
    }
    if(z.group===13){
      if(z.faults.length){
        table("停机前记录　·　RPM / A",["保护","停机 s","上个阶段","窗口 ms","实测","观测","Id","Iq","|Iq| 峰值","余角 °"],
          z.faults.map(({code,label,time,before:b})=>[code+" "+label,fmt(time,4),b?.label??"—",
            f(b?.ms),f(b?.rpm),f(b?.estimate),fmt(b?.id,4),fmt(b?.iq,4),fmt(b?.peak,4),f(b?.angle)]));
        add("p","取停机前最后一个有效样本，电流峰值统计此前最多 100 ms。遇断点或编码器无效帧即截断，缺少历史时显示横线。");
      }
      if(z.rows.length)table("交接电流绝对峰值　·　A",["阶段","起点 s","跨度 ms","初始角 °","Id","Iq","Id 参考","Iq 参考","速度积分","转矩投影"],
        z.rows.map(r=>[r.label,fmt(r.start,4),f(r.ms),f(r.angle),...[r.id,r.iq,r.d,r.q,r.integ,r.torque].map(x=>fmt(x,4))]));
      for(const note of z.notes)add("p",note);
      get("[data-copy]").disabled=!z.rows.length&&!z.faults.length;
      return;
    }
    if(z.group===5){
      if(z.spectra.length)table("稳速电角误差 · 机械阶次幅值 / °",["阶段","起点 s","整圈","1 阶","2 阶","8 阶","12 阶","16 阶","24 阶"],
        z.spectra.map(r=>[r.label,fmt(r.start,4),r.count,...r.amp.map(f)]));
      add("p","有效对照 "+z.used.toLocaleString()+" 帧　·　参考无效 "+z.invalid.toLocaleString()+" 帧　·　停机或非观测 "+z.skipped.toLocaleString()+" 帧");
      if(z.rows.length){
        table("电角误差　·　°",["阶段","起点 s","跨度 ms","帧数","偏置","RMS","P95","峰值"],
          z.rows.map(r=>[r.label,fmt(r.start,4),f(r.ms),r.count,f(r.bias),f(r.rms),f(r.p95),f(r.peak)]));
        table("转速误差与观测状态",["阶段","起点 s","实测均值 RPM","RMS RPM","峰值 RPM","平均 |E| V","鉴相统计峰值","重捕获计数峰值"],
          z.rows.map(r=>[r.label,fmt(r.start,4),f(r.speed),f(r.speedRms),f(r.speedPeak),f(r.emf),fmt(r.lock,3),r.events]));
      }
      if(z.transitions.length)table("角度源切换",["时刻 s","切换前","切换后"],
        z.transitions.map(r=>[fmt(r.time,4),r.from,r.to]));
      for(const note of z.notes)add("p",note);
      add("p","接管仅表示控制器已选择 SMO。重捕获计数会衰减，峰值不等同于事件总数。");
      get("[data-copy]").disabled=!z.rows.length;
      return;
    }
    if(z.group===12){
      for(const note of z.notes)add("p",note);
      if(!z.runs.length){add("p","未找到 MIT 输出段，请确认组 12 的 CH11 含阶段 3。");return;}
      const f4=x=>fmt(x,4);
      table("MIT 单次试验 · 目标与增益",["起点 s","q rad","v rad/s","Kp","Kd","前馈 N·m","Kt N·m/A"],
        z.runs.map(r=>[r.start,r.q,r.v,r.kp,r.kd,r.ff,r.kt].map(f4)));
      table("输出段 · 绝对峰值",["起点 s","采样跨度 ms","位置误差 rad","速度 rad/s","请求 N·m","目标 Iq A","实测 Iq A","结束"],
        z.runs.map(r=>[...[r.start,r.span,r.position,r.speed,r.request,r.limit,r.current].map(f4),r.end]));
      get("[data-copy]").disabled=false;
      return;
    }
    if(z.group===11){
      const f3=x=>fmt(x,3);
      for(const n of z.notes)add("p",n);
      if(!z.moves.length)add("p","未发现连续的目标切换。请先录一段位置保持，再改变目标。");
      table("位置阶跃 · ° / ms",["起点 s","起始 → 目标","10–90%","超调 °","超调 %","±0.1°","±0.2°","±0.5°","到位 ms"],
        z.moves.map(r=>[f3(r.t),f3(r.start)+" → "+f3(r.target),f(r.rise),f3(r.over),pct(r.percent),...r.settle.map(f),f(r.hold)]));
      table("跟踪与保持",["起点 s","目标 °","跟随峰偏 °","静差 °","抖动峰峰 °","峰值 |Iq| A"],
        z.moves.map(r=>[f3(r.t),f3(r.target),f3(r.peak),fmt(r.error,4),fmt(r.noise,4),f3(r.imax)]));
      if(z.repeat.length)table("同向重复定位",["目标 °","方向","次数","到位均值极差 °"],
        z.repeat.map(r=>[f3(r.target),r.dir>0?"正":"反",r.count,fmt(r.max-r.min,4)]));
      if(z.faults.length)table("停机记录",["时间 s","状态"],z.faults.map(r=>[f3(r.t),
        ["跟随超差","疑似堵转","定位超时","边界或运行条件改变"][r.code-11]]));
      get("[data-copy]").disabled=false;
      return;
    }
    const crossing=plan(z.sweep);
    perf(z);
    if(z.diagnosis){
      table("编码器测速对照 · RPM",["起点 s","目标 RPM","开关","原始 σ","候选 σ","角误差峰峰值 °"],
        z.diagnosis.map(d=>[f(d.t),f(d.rpm),d.on?"开":"关",f(d.raw),f(d.fit),fmt(d.span,5)]));
      add("p","两路取自同一运行状态，关闭时仍可预览。实际效果请比较相同工况下开关两次独立实验。");
    }
    if(z.sweep){
      const s=z.sweep;
      table("速度环指令跟踪 · "+(s.hz!=null?"−3 dB 带宽约 "+f(s.hz)+" Hz":s.complete?"未找到 −3 dB 交点":"扫频不完整，暂不计算带宽"),
        ["起点 s","频率 Hz","输入幅值 RPM","幅值比","闭环 dB","闭环相位 °","估算开环 dB"],
        s.rows.map(r=>[f(r.t),r.hz,f(r.amp),fmt(r.gain,4),f(r.db),f(r.phase),f(r.loopDb)]));
      add("h3",crossing).setAttribute("data-crossover","");
      add("p","用 10 kHz 离散 PI × CH1 测速基波 / CH3 Iq 指令基波估计 0 dB 穿越。适用于 CH1 就是反馈、无其他同步激励的小信号段。带宽设计可调整比较目标。");
      add("p","使用组 3 CH2 实际给定与 CH1 编码器滤波转速。每档取 0.2～1.7 秒做同步解调，按单位增益的 −3.01 dB 交点插值。此记录优先显示扫频，稳态实验请另行采集。");
    }
    if(z.fit?.fits){
      table("正反转自动辨识 · 点上方「编码器辨识」看 360° 预览",["阶次","候选峰值 °","相位 °","留出误差","筛选"],z.fit.fits.map(k=>[k.k,fmt(k.amp,5),f(k.phase),pct(k.error*100),k.ok?"候选":"拒绝"]));
    }else if(z.fit?.issue)add("p",z.fit.issue);
    z.notes.forEach(n=>add("p",n));
    const current=z.group===2;
    if(z.pairs.length){
      table("抗齿槽对照　·　同转速配对",["RPM","阻尼","关 / 开起点 s","关 σ","开 σ","波动降幅","2 阶降幅","8 阶降幅","24 阶降幅","补偿 σ mA"],
        z.pairs.map(p=>[f(p.rpm),p.damping?"开":"关",f(p.offTime)+" / "+f(p.onTime),f(p.off),f(p.on),pct(p.delta),pct(p.changes[0]),pct(p.changes[1]),pct(p.changes[3]),f(p.comp)]));
      add("p","降幅为（关 − 开）/ 关。负值表示增大。开关按请求状态分组，请同时核对补偿电流、带宽和负载。小基线下百分比对噪声很敏感。");
    }else if(z.group===9)add("p","尚无匹配对照。保持同方向、同转速、同阻尼和有效齿槽表，补齐开与关的各两整圈稳态记录。");
    if(z.steps.length){
      table(current?"电流阶跃　·　A / ms":"速度阶跃　·　RPM / ms",
        ["指令","起点 s","10–90%","方向峰值","表观超调","±5% 调节",...current?[]:["±5 RPM"],current?"末段误差 mA":"稳态误差"],
        z.steps.map(m=>[m.axis+"  "+fmt(m.from,4)+" → "+fmt(m.to,4),fmt(m.start,4),fmt(m.rise,3),fmt(m.peak,current?4:2),pct(m.over),fmt(m.settle,3),...current?[]:[f(m.rpm5)],m.error==null?"—":f(m.error*(current?1000:1))]));
      add("p",current?"末段取最后 20% 的样本。调节时间要求末尾连续至少 0.5 ms 留在误差带内。":"峰值取指令后 50 ms 内，表观超调包含纹波，按阶跃幅度计算。调节时间从最后一次进入误差带起，要求持续到末尾且至少 20 ms。");
      add("p","±5% 取指令变化量的 5%。误差为实测均值减指令。未跨阈值、观察不足或未保持在误差带内时显示 —。");
    }
    if(z.steady.length){
      const direct=z.group===9;
      table("稳态与机械阶次　·　RPM",["目标",...direct?["齿槽 / 阻尼"]:[],"起点 s","均值","σ","范围","圈数","2 阶","8 阶","16 阶","24 阶"],
        z.steady.map(r=>[f(r.rpm),...direct?[(r.valid?r.on?"开":"关":"表无效")+" / "+(r.damping?"开":"关")]:[],f(r.start),f(r.mean),f(r.sd),f(r.lo)+" ~ "+f(r.hi),r.turns||"—",...[0,1,2,3].map(k=>f(r.features?.[k].amp))]));
      add("p","每段跳过前 0.5 s，按机械角等间隔插值。"+(direct?"以编码器角度计算跨圈同步幅值。":"由转速积分估算机械角，列出逐圈幅值的均值。")+"仅凭同一编码器无法区分轴速变化与测角误差。");
      const ref=z.steady.filter(r=>r.features?.[0].angle!=null);
      if(ref.length)table("独立角度基准　·　同步误差峰值 °",["RPM","起点 s","2 阶","8 阶","16 阶","24 阶"],ref.map(r=>[f(r.rpm),f(r.start),...r.features.map(h=>fmt(h.angle,5))]));
    }
    get("[data-copy]").disabled=false;
    body.scrollTop=0;
  }
  async function run(files){
    const token=++request;
    window.EncoderLab.update(null);
    worker?.terminate();report="";get("[data-copy]").disabled=true;
    body.replaceChildren();status.textContent="正在读取原始采样…";
    function fail(msg){
      if(token!==request)return;
      worker?.terminate();status.textContent=String(msg);body.replaceChildren();instructions();
    }
    try{
      if(files?.length>8||files?.some(f=>f.size>128*1024*1024)||files?.reduce((sum,f)=>sum+f.size,0)>384*1024*1024)
        throw Error("最多 8 份 CSV，单份 ≤128 MiB，合计 ≤384 MiB，请按实验分段导出");
      const buf=files?null:await window.__TAURI__.core.invoke("motor_snapshot");
      if(token!==request)return;
      worker=new Worker("motor-analysis.js");
      worker.onerror=e=>fail(e.message||"分析脚本加载失败");
      worker.onmessage=({data})=>{
        if(token!==request)return;
        worker.terminate();
        if(data.error)return fail(data.error);
        render(data,files?.map((f,i)=>(files.length>1?"#"+(i+1)+" ":"")+f.name).join("　")||"当前工作区 · 按组号映射");
      };
      worker.postMessage({files,buf},buf?[buf]:[]);
    }catch(e){fail(e);}
  }
  get("[data-encoder]").onclick=()=>window.EncoderLab.open();
  get("[data-buffer]").onclick=()=>run(null);
  get("[data-file]").onclick=()=>input.click();
  input.onchange=()=>{const files=Array.from(input.files);input.value="";if(files.length)run(files);};
  get("[data-close]").onclick=()=>dialog.close();
  get("[data-copy]").onclick=async()=>{
    try{await navigator.clipboard.writeText(report+"\n"+(get("[data-crossover]")?.textContent||""));status.textContent="表格已复制，可粘贴至 Excel";}
    catch{status.textContent="剪贴板不可用，请选中表格复制";}
  };
  document.getElementById("wbSmoLab").onclick=()=>{
    dialog.showModal();
    run(null);
  };
  document.getElementById("wbMotorLab").onclick=()=>dialog.showModal();
  instructions();
})();

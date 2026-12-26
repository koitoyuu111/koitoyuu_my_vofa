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
    add("h3","速度与机械阶次");
    add("p","在 03 速度环、09 齿槽对照或 10 编码器诊断组读取当前段原始样本，或选择这些组默认通道名的全通道 CSV。每个转速保持 0.5 秒后至少再记录两整圈。");
    add("h3","抗齿槽对照");
    add("p","组 9 中保持同向、同速、同负载、同带宽及同阻尼，确认齿槽表有效。手动分别记录关和开，程序自动配对。分析不会改变电机状态。");
    add("p","组 9 可在末列附加独立、同步、同方向的机械角 ref_angle_rad（弧度）计算角误差。仅有板载编码器时提供阶次线索，不生成修正表。");
  }
  function render(z,name){
    body.replaceChildren();
    status.textContent=name+"　·　"+z.n.toLocaleString()+" 帧　·　"+({2:"电流阶跃",3:"速度环",9:"齿槽对照",10:"编码器诊断"})[z.group];
    report=status.textContent+"\n"+z.notes.join("\n")+"\n";
    window.EncoderLab.update(z);
    if(z.diagnosis){
      table("编码器测速对照 · RPM",["起点 s","目标 RPM","开关","原始 σ","候选 σ","角误差峰峰值 °"],
        z.diagnosis.map(d=>[f(d.t),f(d.rpm),d.on?"开":"关",f(d.raw),f(d.fit),fmt(d.span,5)]));
      add("p","两路取自同一运行状态，关闭时仍可预览。实际效果请比较相同工况下开关两次独立实验。");
    }
    if(z.sweep){
      const s=z.sweep;
      table("速度环指令跟踪 · "+(s.hz!=null?"−3 dB 带宽约 "+f(s.hz)+" Hz":s.complete?"未找到 −3 dB 交点":"扫频不完整，暂不计算带宽"),
        ["起点 s","频率 Hz","输入幅值 RPM","幅值比","增益 dB","相位 °"],
        s.rows.map(r=>[f(r.t),r.hz,f(r.amp),fmt(r.gain,4),f(r.db),f(r.phase)]));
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
  async function run(file){
    const token=++request;
    window.EncoderLab.update(null);
    worker?.terminate();report="";get("[data-copy]").disabled=true;
    body.replaceChildren();status.textContent="正在读取原始采样…";
    function fail(msg){
      if(token!==request)return;
      worker?.terminate();status.textContent=String(msg);body.replaceChildren();instructions();
    }
    try{
      if(file?.size>128*1024*1024)throw Error("文件超过 128 MiB，请按实验分段导出");
      const buf=file?null:await window.__TAURI__.core.invoke("motor_snapshot");
      if(token!==request)return;
      worker=new Worker("motor-analysis.js");
      worker.onerror=e=>fail(e.message||"分析脚本加载失败");
      worker.onmessage=({data})=>{
        if(token!==request)return;
        worker.terminate();
        if(data.error)return fail(data.error);
        render(data,file?.name||"当前工作区 · 按组号映射");
      };
      worker.postMessage({file,buf},buf?[buf]:[]);
    }catch(e){fail(e);}
  }
  get("[data-encoder]").onclick=()=>window.EncoderLab.open();
  get("[data-buffer]").onclick=()=>run(null);
  get("[data-file]").onclick=()=>input.click();
  input.onchange=()=>{const file=input.files[0];input.value="";if(file)run(file);};
  get("[data-close]").onclick=()=>dialog.close();
  get("[data-copy]").onclick=async()=>{
    try{await navigator.clipboard.writeText(report);status.textContent="表格已复制，可粘贴至 Excel";}
    catch{status.textContent="剪贴板不可用，请选中表格复制";}
  };
  document.getElementById("wbMotorLab").onclick=()=>dialog.showModal();
  instructions();
})();

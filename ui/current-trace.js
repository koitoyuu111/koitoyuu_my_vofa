// One capture per connection, shared by all workspace views. Repainting a
// widget never arms the controller, changes setpoints, or discards the last shot.
window.createCurrentTrace=function(invoke,toast){
  const states=["空闲","等待 Id / Iq 目标变化","正在采集","捕获完成","捕获中断，请重新等待"];
  let epoch=null,busy=false,saved=null,savedEpoch=null,live=null,pending=null,refresh=null,checkedAt=0;
  let message="未连接 USB JustFloat",bad=false;
  const roots=()=>document.querySelectorAll(".wb-trace");
  const controls=()=>document.querySelectorAll("[data-board-switch]");
  function syncSwitches(){
    for(const item of controls())item.updateSwitch?.(live,pending);
  }
  function paint(root){
    const get=q=>root.querySelector(q);
    for(const btn of root.querySelectorAll("[data-action]")){
      btn.disabled=busy||pending!==null||(btn.dataset.action==="save"?!saved:epoch==null);
    }
    get(".tr-note").textContent=message;
    get(".tr-note").classList.toggle("dev-bad",bad);
    if(!saved)return;
    const z=saved;
    get(".tr-meta").textContent=(savedEpoch===epoch?"已读":"上次连接")+" #"+z.id+" · "+Number(z.bw.toFixed(2))+" Hz · 齿槽"+(z.flags&1?"开":"关")+" · 阻尼"+(z.flags&2?"开":"关");
    get(".tr-meta").title="Kp "+z.kp.toFixed(4)+" · Ki×Ts "+z.ki.toFixed(4)+" · 触发前 "+z.trigger+" 拍";
    const q=root.axis||0;
    if(root.shot!==z||root.plottedAxis!==q){
      get(".tr-chart").innerHTML=plot(z,q);
      const m=window.MotorAnalysis.trace(z,q);
      get(".tr-results").textContent=m?window.MotorAnalysis.summary(m):"该轴未检测到完整阶跃";
      root.shot=z;root.plottedAxis=q;
    }
  }
  function update(text,error=false){
    if(text!==undefined){message=text;bad=error;}
    for(const root of roots())paint(root);
    syncSwitches();
  }
  function mount(root,tile){
    root.classList.add("wb-trace");
    root.innerHTML='<div class="tr-tools"><button class="btn" data-action="arm">等待阶跃</button><button class="btn btn-primary" data-action="read">读取捕获</button><button class="btn" data-action="save">导出 CSV</button><button class="btn" data-action="cancel" title="丢弃板端捕获，保留已读曲线">清空板端</button><span class="tr-note" role="status"></span></div>'+
      '<div class="tr-legend"><button class="btn" data-axis="0">Id</button><button class="btn" data-axis="1">Iq</button><span style="color:#c57c23">┄ 指令</span><span style="color:#558bd7">━ 参考</span><span style="color:#0caa8c">━ 实测</span><span class="tr-meta">20 kHz · 192 拍 · ms / A</span></div>'+
      '<div class="tr-chart"><p>在已运行的有感电流模式点「等待阶跃」，手动改变 Id 或 Iq 目标后读取。<br>捕获本身不会启动电机。重新等待将替换板端记录。</p></div><div class="tr-results" title="按指令幅度计算，误差为末段实测均值减指令"></div>';
    const select=q=>{
      root.axis=q;
      root.querySelectorAll("[data-axis]").forEach(b=>b.setAttribute("aria-pressed",Number(b.dataset.axis)===q));
      paint(root);
    };
    root.addEventListener("click",e=>{
      const b=e.target.closest("button");
      if(!b)return;
      if(b.dataset.axis!=null){tile.traceAxis=Number(b.dataset.axis);select(tile.traceAxis);}
      else if(b.dataset.action==="save")exportCsv();
      else if(b.dataset.action)capture(b.dataset.action);
    });
    select(tile.traceAxis===1?1:0);
  }
  function plot(z,q){
    const y=z.rows.flatMap(r=>[r[q],r[q+2],r[q+4]]);
    const min=Math.min(...y),max=Math.max(...y),span=Math.max(.02,max-min)*1.2;
    const x=i=>68+898*i/(z.rows.length-1),v=a=>105-(a-(max+min)/2)*158/span;
    const ms=i=>((i-z.trigger)*1000/z.hz).toFixed(2);
    const axis=q?"Iq A":"Id A";
    let svg='<svg viewBox="0 0 990 219" role="img" aria-label="'+axis+' 电流阶跃"><text x="8" y="16">'+axis+'</text>';
    for(let i=0;i<=4;i++){
      const a=(min+max)/2+span*(i/4-.5);
      svg+='<path stroke="currentColor" opacity=".16" d="M68 '+v(a)+'H966"/><text x="61" text-anchor="end" y="'+(v(a)+4)+'">'+a.toFixed(3)+'</text>';
    }
    for(let i=0;i<z.rows.length;i+=32){
      svg+='<text text-anchor="middle" x="'+x(i)+'" y="207">'+ms(i)+'</text>';
    }
    svg+='<path stroke="currentColor" opacity=".5" stroke-dasharray="3 4" d="M'+x(z.trigger)+' 20V184"/>';
    ["#d38428","#558bd7","#0caa8c"].forEach((color,j)=>{
      const d=z.rows.map((r,i)=>(i?(j?"L":"H"):"M")+x(i)+(i&&!j?"V":" ")+v(r[q+j*2])).join(" ");
      svg+='<path stroke="'+color+'" fill="none" stroke-width="2" '+(!j?'stroke-dasharray="5 4"':'')+' d="'+d+'"/>';
    });
    z.rows.forEach((r,i)=>{
      svg+='<rect x="'+(x(i)-2.4)+'" y="20" width="4.85" height="165" fill="transparent"><title>'+ms(i)+' ms · '+axis+' 指令 / 参考 / 实测 '+[r[q],r[q+2],r[q+4]].map(a=>a.toFixed(4)).join(" / ")+' A</title></rect>';
    });
    return svg+'<text x="962" y="207" text-anchor="end">ms</text></svg>';
  }
  async function capture(action){
    if(epoch==null||busy||pending!==null)return;
    const ep=epoch;
    busy=true;update(action==="read"?"正在校验采样页…":"正在确认…");
    try{
      if(refresh)await refresh.catch(()=>{});
      if(epoch!==ep)return;
      const z=await invoke("current_trace",{epoch:ep,action});
      if(epoch!==ep)return;
      if(z.rows.length){saved=z;savedEpoch=ep;}
      if(z.state!==3)live=z.flags;
      update(states[z.state]+(z.state===3&&!z.rows.length?"，请读取":"")+(saved&&!z.rows.length?" · 图为上次读取":""));
    }catch(e){if(epoch===ep)update(String(e),true);}
    finally{busy=false;update();}
  }
  async function exportCsv(){
    if(!saved||busy)return;
    const {rows,trigger,flags,bw,kp,ki}=saved;
    busy=true;update();
    try{
      const path=await invoke("save_current_trace",{rows,trigger,flags,bw,kp,ki});
      if(path)toast("已导出 "+path);
    }catch(e){toast(String(e));}
    finally{busy=false;update();}
  }
  // Frozen trace flags describe the trigger instant, never a live switch.
  async function readFlags(ep){
    const z=await invoke("current_trace",{epoch:ep,action:"switches"});
    if(ep!==epoch)throw Error("连接已变更");
    if(![0,1,2,3].includes(z.flags))throw Error("开关反馈无效");
    live=z.flags;checkedAt=Date.now();syncSwitches();
    return live;
  }
  function hardware(report){
    if(epoch==null||report.epoch!==epoch||busy||pending!==null||refresh||!controls().length||Date.now()-checkedAt<2500)return;
    const ep=epoch;
    checkedAt=Date.now();
    refresh=readFlags(ep).catch(()=>{if(epoch===ep){live=null;syncSwitches();}}).finally(()=>{refresh=null;});
  }
  async function setSwitch(id,val,send){
    if(epoch==null)return send();
    if(busy||pending!==null){toast("正在确认设备状态，请稍后重试");return false;}
    const ep=epoch;
    pending=id;update();
    try{
      if(refresh)await refresh;
      if(epoch!==ep||!await send())return false;
      if(epoch!==ep)return false;
      const result=await readFlags(ep);
      const actual=(result>>(id===0x45?1:0))&1;
      const name=id===0x45?"参考阻尼":"齿槽补偿";
      if(actual!==val){
        toast(name+"未生效，已恢复板端值。"+(id===0x45?"请停机后设置。":"请检查齿槽表和校准状态。"));
        return false;
      }
      toast(name+"已确认"+(actual?"开启":"关闭"));return true;
    }catch(e){
      if(epoch===ep){live=null;toast("开关状态未确认 · "+String(e));}
      return false;
    }finally{
      if(epoch===ep){
        for(const el of controls())if(Number(el.dataset.boardSwitch)===id)el.finishSwitch?.();
      }
      pending=null;update();
    }
  }
  return {mount,hardware,setSwitch,values:()=>[live,pending],link(ep){
    if(ep===epoch)return;
    epoch=ep;live=null;checkedAt=0;
    update(ep==null?"未连接 USB JustFloat":"已连接 · 有感电流模式");
  }};
};

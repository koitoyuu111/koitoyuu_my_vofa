// One command per explicit click. A new USB session invalidates all board reads.
(function(){
  "use strict";
  let epoch=null,busy=false;
  const tiles=new Set();
  const call=(ep,action="read",before=[],values=[])=>{
    if(ep==null||ep!==epoch)throw Error("请先连接 3.5.0 或 3.5.1 · USB JustFloat");
    return window.__TAURI__.core.invoke("servo_board",{epoch:ep,action,before,values,confirmed:action!=="read"});
  };
  const read=ep=>call(ep);
  const phase=["停机","加速","匀速","减速","整定","到位",,,,,,"跟随超差","疑似堵转","定位超时","位置条件改变"];
  const fmt=v=>Number(v.toFixed(4));
  async function motion(ep,id,value,toast){
    if(busy)throw Error("正在确认上一次位置指令");
    if(!Number.isFinite(value)||Math.abs(value)>5760)throw Error("角度超出范围");
    busy=true;
    try{
      const b=await read(ep), action=["absolute","relative","return"][id-0xd4];
      if(!action||!b.running||!b.position||b.phase!==5||b.group!==11||b.auto)
        throw Error("请确认在 11 位置诊断组，位置模式手动使能且已到位");
      const end=id===0xd4?value:b.goal+value;
      if(Math.abs(end)>5760||id===0xd6&&(Math.abs(value)<1||Math.abs(value)>90))
        throw Error("目标范围 ±5760°，往返幅度 1～90°");
      const description=id===0xd6?"往返 3 次，最后保持起点":"移动并保持终点";
      if(!window.confirm("当前位置目标 "+fmt(b.goal)+"° → "+fmt(end)+"°\n"+description+
        "。限速 "+b.cfg[1]+" RPM。确认台架与行程允许后再继续。"))return false;
      const r=await call(ep,action,b.cfg,[value,b.goal]);
      toast("板端已接收 · 目标 "+fmt(r.goal)+"°");
      return true;
    }finally{busy=false;}
  }
  function mount(body,api){
    body.classList.add("servo-panel");
    body.innerHTML='<div class="sv-line"><strong>位置伺服</strong><button class="btn" data-read>读取板端</button><button class="btn" data-group>组 11</button></div>'+
      '<div role="status">连接后读取板端参数</div><div class="sv-grid"></div>'+
      '<div class="sv-line"><button class="btn" data-apply disabled>停机应用至 RAM</button><small>不写 Flash</small></div>'+
      '<div class="sv-line sv-motion"><select aria-label="定位方式"><option value="87">单圈 · 最短路径</option><option value="212">多圈 · 绝对</option><option value="213">相对 · 阶跃</option><option value="214">往返 · 三次</option></select>'+
      '<input aria-label="目标或偏移角度" type="number" step="any" placeholder="角度" value="5">°</div>'+
      '<div class="sv-line"><button class="btn btn-primary" data-send>确认目标</button><button class="btn" data-stop>停止</button><button class="btn" data-lab>性能分析</button></div>'+
      '<small>多圈以使能时为第 0 圈。相对和往返基于当前目标。组 11 到位后可测，断开连接不会停止运动。</small>';
    const $=s=>body.querySelector(s), status=$('[role=status]'), apply=$('[data-apply]');
    const mode=$(".sv-motion select"), target=$(".sv-motion input");
    const modeId=()=>Number(mode.value);
    const updateAngle=window.WorkbenchCommands.angleSlider($(".sv-motion"),target,modeId,()=>"°",
      ()=>api.session?.()??epoch,()=> $("[data-send]").click());
    // 单圈目标不应在切到相对运动后变成同样大小的增量。
    const drafts=new Map();
    let previous=modeId();
    mode.onchange=()=>{
      drafts.set(previous,target.value);
      previous=modeId();
      target.value=drafts.get(previous)??(previous===0xd4?"":"5");
      updateAngle();
    };
    const fields=["Kp · RPM/rad","限速 · RPM","加速度 · RPM/s","速度前馈","轨迹","位置模式补偿"].map((title,i)=>{
      const label=document.createElement("label");label.textContent=title;
      const field=document.createElement(i<4?"input":"select");
      if(i<4){
        field.type="number";field.step="any";field.placeholder="待读取";
        [field.min,field.max]=[[10,5000],[5,2000],[10,3000],[0,1]][i];
      }else (i===4?["梯形","S 曲线"]:["关","测速","机械角","两者"]).forEach((x,k)=>field.add(new Option(x,k)));
      label.append(field);$(".sv-grid").append(label);
      return field;
    });
    let board=null,seq=0;
    function display(b){
      board=b;
      b.cfg.forEach((v,i)=>fields[i].value=String(v));
      status.textContent="板端 · "+(b.position?phase[b.phase]||"未知":"非位置模式")+" · "+(b.stopped?"停机":b.auto?"往返中":"运行")+
        " · "+(b.table?"补偿表有效":"无同向补偿表");
      apply.disabled=!b.stopped;
    }
    async function sync(write=false){
      const ep=epoch,token=++seq;
      apply.disabled=true;
      status.textContent="正在核对板端…";
      try{
        let b;
        if(write){
          if(!board?.stopped||fields.some(e=>!e.value||!e.checkValidity()))throw Error("请停机读取并检查参数范围");
          const values=fields.map(x=>Number(x.value));
          b=await call(ep,"apply",board.cfg,values);
        } else b=await read(ep);
        if(token!==seq||ep!==epoch)return;
        display(b);
        if(write)api.toast("已回读确认 · RAM");
      }catch(e){if(token===seq){status.textContent=String(e);apply.disabled=!board?.stopped;}}
    }
    $("[data-read]").onclick=()=>sync();
    apply.onclick=()=>sync(true);
    $("[data-group]").onclick=()=>api.switchGroup(11,true);
    $("[data-lab]").onclick=()=>document.getElementById("wbMotorLab").click();
    $("[data-stop]").onclick=()=>api.send(2,0,"停止");
    $("[data-send]").onclick=async()=>{
      const id=modeId(),v=target.valueAsNumber;
      if(!Number.isFinite(v))return api.toast("请输入角度");
      if(id===87)return window.WorkbenchCommands.dispatch(id,window.WorkbenchCommands.position(v,"°"),api);
      try{if(await motion(epoch,id,v,api.toast))sync();}catch(e){status.textContent=String(e);}
    };
    const entry={body,reset(){
      updateAngle();
      seq++;board=null;apply.disabled=true;
      fields.forEach(e=>e.value="");
      status.textContent="连接后读取板端参数";
      if(epoch!=null)sync();
    }};
    for(const t of tiles)if(!t.body.isConnected)tiles.delete(t);
    tiles.add(entry);
    entry.reset();
  }
  window.ServoLab={mount,read,motion,link(ep){
    if(epoch===ep)return;
    epoch=ep;
    for(const t of tiles)if(t.body.isConnected)t.reset();else tiles.delete(t);
  }};
})();

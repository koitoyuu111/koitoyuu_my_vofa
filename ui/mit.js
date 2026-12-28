// 组 12 使用独立的 USB 事务。页面刷新、输入编辑和读取都不会发出运动命令。
(function(){
  "use strict";
  let epoch=null, busy=false;
  const panels=new Set();
  const phase=["未配置","已配置","等待目标","输出中","到期停机","保护停机"];
  const fields=[
    ["Kt","力矩常数","N·m/A",0.001,5],
    ["q","相对位置","rad",-1,1],
    ["v","机械角速度","rad/s",-10,10],
    ["Kp","刚度","N·m/rad",0,5],
    ["Kd","阻尼","N·m·s/rad",0,0.5],
    ["τff","前馈力矩","N·m",-0.5,0.5]
  ];
  function call(ep,action,expected=0,values=[]){
    if(ep==null||ep!==epoch)throw Error("请先连接 USB JustFloat 和 App 3.7.0～3.9.1");
    return window.__TAURI__.core.invoke("mit_board",{epoch:ep,action,expected,values,confirmed:action!=="read"});
  }
  const read=ep=>call(ep,"read");
  function mount(body,api){
    body.classList.add("mit-panel");
    body.innerHTML='<div class="mit-row"><button class="btn" data-read>读取状态</button><button class="btn" data-group>组 12</button>'+
      '<button class="btn btn-danger-outline" data-stop>停止</button></div>'+
      '<div data-state role="status"></div><div class="mit-fields">'+fields.map(([symbol,title,unit,min,max],i)=>
        '<label><span>'+title+' <b>'+symbol+'</b></span><input type="number" required step="any" min="'+min+'" max="'+max+
        '" placeholder="实际值" title="'+min+' ～ '+max+' '+unit+'" value="'+(i?0:"")+'"><small>'+unit+'</small></label>').join("")+
      '</div><div class="mit-row"><button class="btn" data-config>配置 MIT</button>'+
      '<button class="btn btn-primary" data-apply>发送一次 · 500 ms</button></div>'+
      '<small>停机配置 Kt → 手动使能 → 15 s 内确认。使能点为零，结束自动停机。Iq ≤ 1 A，仅 RAM。</small>';
    const $=s=>body.querySelector(s), inputs=[...body.querySelectorAll("input")], status=$("[data-state]");
    let seq=0, timer;
    const text=b=>"组 "+b.group+" · "+(b.mode===10?"MIT":"模式 "+b.mode)+" · "+phase[b.phase]+
      (b.running?" · 已使能":b.stopped?" · 停机":" · 校准中")+(b.ready?"":" · 条件未满足")+
      (b.kt>0?" · 板端 Kt "+Number(b.kt.toPrecision(6)):"");
    function paint(){
      const off=busy||epoch==null;
      for(const k of ["read","config","apply"])$("[data-"+k+"]").disabled=off;
    }
    async function run(action){
      if(busy)return;
      clearTimeout(timer);
      const ep=epoch,ticket=++seq,session=api.session();
      const active=()=>ep===epoch&&ticket===seq&&body.isConnected;
      const values=inputs.map(e=>e.valueAsNumber);
      busy=true;refresh();
      try{
        if(action!=="read"){
          const bad=inputs.slice(0,action==="config"?1:6).find(e=>!e.checkValidity());
          if(bad){bad.reportValidity();return;}
        }
        status.textContent="正在核对板端…";
        const state=await read(ep);
        if(!active())return;
        status.textContent=text(state);
        if(action==="read")return;
        if(api.session()!==session||state.group!==12||!state.ready)throw Error("请核对组 12、校准、零偏和急停状态");
        const [kt,q,v,kp,kd,ff]=values;
        const config=action==="config";
        if(config&&!state.stopped)throw Error("请先停机，再配置 Kt");
        if(!config&&(state.mode!==10||!state.running||state.phase!==2||Math.fround(kt)!==Math.fround(state.kt)))
          throw Error("请核对 Kt，停机配置 MIT 后手动使能，15 s 内确认");
        const msg=config?"配置 Kt = "+kt+" N·m/A 并切至 MIT。请确认常数与本机 Iq 定义匹配。不会使能。":
          "确认执行一次 500 ms MIT 试验？以使能位置为零。\nq "+q+" rad，v "+v+" rad/s\nKp "+kp+"，Kd "+kd+"，前馈 "+ff+" N·m\nKt "+kt+" N·m/A。请确认负载已固定、行程清空，能独立断电。";
        if(!window.confirm(msg)||!active()||api.session()!==session)return;
        const reply=await call(ep,action,state.tag,config?[kt]:values.slice(1));
        if(!active())return;
        status.textContent=text(reply)+(config?" · 请手动使能":"");
        api.diag.queryHardware?.();
        if(!config)timer=setTimeout(()=>{if(active())run("read");},650);
      }catch(e){if(active())status.textContent=String(e);}
      finally{busy=false;refresh();}
    }
    $("[data-stop]").onclick=()=>{seq++;clearTimeout(timer);status.textContent="已请求停止，请核对板端";api.send(2,0,"停止");};
    $("[data-group]").onclick=()=>api.switchGroup(12,true);
    for(const action of ["read","config","apply"])$("[data-"+action+"]").onclick=()=>run(action);
    const entry={body,paint,reset(){
      seq++;clearTimeout(timer);inputs.forEach((e,i)=>e.value=i?"0":"");
      status.textContent=epoch==null?"请连接 App 3.7.0～3.9.1 · USB JustFloat":"请读取状态并确认组 12";
      paint();
    }};
    refresh();
    panels.add(entry);
    entry.reset();
  }
  function refresh(){
    for(const item of panels)if(item.body.isConnected)item.paint();else panels.delete(item);
  }
  window.MitLab={mount,read,link(ep){
    if(epoch===ep)return;
    epoch=ep;refresh();
    for(const item of panels)item.reset();
  }};
})();
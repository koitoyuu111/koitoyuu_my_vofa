// Captures use the MCU clock. Never send a target, mode or enable command here.
window.createCurrentTrace=function(invoke){
  const $=id=>document.getElementById("tr"+id);
  const states=["空闲","正在等待 Id 或 Iq 目标发生变化","正在采集","捕获完成","捕获中断，请重新等待"];
  let epoch=null, busy=false, saved=null;
  const note=(text,bad=false)=>{$("Note").textContent=text;$("Note").classList.toggle("dev-bad",bad);};
  function buttons(){
    for(const id of ["Arm","Read","Cancel"])$(id).disabled=busy||epoch==null;
    $("Save").disabled=busy||!saved;
  }
  function plot(z,q){
    const y=z.rows.flatMap(r=>[r[q],r[q+2],r[q+4]]);
    const min=Math.min(...y),max=Math.max(...y),span=Math.max(.02,max-min)*1.2;
    const x=i=>68+898*i/(z.rows.length-1),v=a=>105-(a-(max+min)/2)*158/span;
    const ms=i=>((i-z.trigger)*1000/z.hz).toFixed(2);
    const axis=q?"Iq":"Id";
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
    return svg+"</svg>";
  }
  async function capture(action){
    if(epoch==null||busy)return;
    const ep=epoch;
    busy=true;buttons();note(action==="read"?"正在读取并校验采样页…":"正在确认板端状态…");
    try{
      const z=await invoke("current_trace",{epoch:ep,action});
      if(ep!==epoch)return;
      note(states[z.state]+(z.state===3&&!z.rows.length?"，请点击读取捕获。":""));
      if(z.rows.length){
        saved=z;
        $("Meta").textContent="捕获 #"+z.id+"  ·  192 拍  ·  触发前 "+z.trigger+" 拍  ·  "+Number(z.bw.toFixed(1))+" Hz  ·  Kp "+z.kp.toFixed(4)+"  ·  Ki×Ts "+z.ki.toFixed(4)+"  ·  齿槽 "+(z.flags&1?"开":"关")+"  ·  阻尼 "+(z.flags&2?"开":"关");
        $("Plots").innerHTML=plot(z,0)+plot(z,1);
      }else if(saved)$("Note").textContent+=" 下方保留上次读取结果。";
    }catch(e){if(ep===epoch)note(String(e),true);}
    finally{busy=false;buttons();}
  }
  $("Arm").onclick=()=>capture("arm");
  $("Read").onclick=()=>capture("read");
  $("Cancel").onclick=()=>capture("cancel");
  $("Save").onclick=async()=>{
    if(!saved||busy)return;
    const {rows,trigger,flags,bw,kp,ki}=saved;
    busy=true;buttons();
    try{
      const path=await invoke("save_current_trace",{rows,trigger,flags,bw,kp,ki});
      if(path)note("已导出 "+path);
    }catch(e){note(String(e),true);}
    finally{busy=false;buttons();}
  };
  buttons();
  return {link(ep){
    if(ep===epoch)return;
    epoch=ep;buttons();
    note((ep==null?"未连接。":"已连接。捕获不会启动电机或改变目标。")+(saved?" 下方为上次读取结果。":""));
  }};
};

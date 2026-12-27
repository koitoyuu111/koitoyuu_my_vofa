// Analysis remains offline until an explicit board operation.
(function(){
  const EM=window.EncoderModel;
  let epoch=null,board=null,busy=false,report=null;
  const dialog=document.createElement("dialog");
  dialog.id="encoderLab";
  dialog.innerHTML='<header><strong>4310　编码器辨识</strong><small>机械角同步　/　仅修正测速</small><button class="btn" data-close>返回</button></header>'+
    '<main><section class="fit-device">'+
    '<div class="fit-tools"><button class="btn btn-primary" data-fit="selfTest">一键测试编码器</button><small>3.4+　停机静置或手转，仅检查采样连贯性，不驱动电机、不写参数。</small></div>'+
    '<p class="fit-test" role="status"></p><div class="fit-tools">'+
    Object.entries({read:"读取板端",apply:"应用到 RAM",on:"开启补偿",off:"关闭补偿",reload:"重载 Flash",clear:"恢复原始测速",save:"单独保存 Flash"}).map(([k,t])=>'<button class="btn" data-fit="'+k+'">'+t+'</button>').join("")+
    '</div><p class="fit-board"></p><p class="fit-msg" role="status"></p><p class="fit-guard"></p>'+
    '<small>仅停机可改。应用或重载系数会关闭补偿。3.6.0 可在设备页保存上电开关。组 10 可先看候选测速，开启后仅用于有感纯速度 PI。恢复原始测速会清空 RAM 系数，不改 Flash。</small></section>'+
    '<section class="fit-result"></section></main>';
  document.body.append(dialog);
  const $=q=>dialog.querySelector(q),box=$(".fit-result"),msg=$(".fit-msg"),test=$(".fit-test");
  const fmt=(v,d=2)=>Number.isFinite(v)?String(+v.toFixed(d)):"—";
  const invoke=(ep,action="read",expected=0,values=[])=>window.__TAURI__.core.invoke("encoder_fit",{epoch:ep,action,expected,values,confirmed:!["read","selfTest"].includes(action)});
  function coeff(){
    if(!report?.fit?.fits||!$("#fitSeg"))return [];
    return report.fit.fits.flatMap(f=>{
      const ratio=Number($("#ratio"+f.k).value);
      return f.coeff.map(x=>f.ok&&$("#fit"+f.k).checked?x*ratio/100:0);
    });
  }
  function description(values){
    return EM.orders.slice(0,values.length/2).map((n,m)=>n+"阶 ("+fmt(values[m*2],6)+", "+fmt(values[m*2+1],6)+")").join("　");
  }
  function guard(){
    if(!report?.fit?.fits||!$("#fitSeg"))return "请先载入组 9 正反转数据";
    const reason=EM.validate(coeff(),board?.values.length===4);
    if(reason)return reason;
    if(!board)return "应用前请读取板端";
    if(!(board.flags&64))return "板端标定未就绪";
    if(report.fit.dir!==((board.flags&32)?-1:1))return "方向标定不符，禁止应用";
    return "";
  }
  function paint(){
    const flags=board?.flags||0,stopped=!!(flags&1);
    $(".fit-board").textContent=!board?(epoch==null?"USB JustFloat 未连接":"尚未读取本次连接"):
      [board.values.length===4?"2 / 8 阶固件":"多阶固件",stopped?"已停机":"非停机或标定中",flags&4?"补偿开":"补偿关",flags&2?"有系数":"原始测速",flags&16?"与 Flash 一致":flags&8?"与 Flash 不同":"未保存","序号 "+board.seq,"RAM [°] "+description(board.values)].join("　·　");
    const reason=guard();
    $(".fit-guard").textContent=report?.fit?.fits?reason:"";
    for(const b of dialog.querySelectorAll("[data-fit]")){
      const action=b.dataset.fit;
      b.disabled=busy||epoch==null||(!["read","selfTest"].includes(action)&&!stopped)||
        (action==="apply"&&!!reason)||
        (action==="on"&&(!(flags&2)||!(flags&64)||!(flags&128)||!!(flags&4)))||
        (action==="off"&&!(flags&4))||(action==="save"&&(!(flags&64)||!!(flags&16)))||
        (action==="reload"&&!(flags&8));
    }
  }
  async function transact(action){
    const ep=epoch,b=board;
    if(busy||ep==null||(!b&&!["read","selfTest"].includes(action)))return;
    if(action==="selfTest"){
      busy=true;paint();test.textContent="正在读取编码器采样…";
      try{
        const r=await invoke(ep,action);
        if(ep===epoch)test.textContent=(r.ok?"测试通过 · ":"测试未通过 · ")+r.detail;
      }catch(e){if(ep===epoch)test.textContent="未完成 · "+String(e);}
      finally{busy=false;paint();}
      return;
    }
    if(action==="apply"&&guard()){paint();return;}
    const values=action==="apply"?coeff():[];
    if(["apply","save","clear","on"].includes(action)){
      const desc={apply:"替换 RAM 系数并保持补偿关闭",save:"将板端 RAM 系数永久写入编码器专用 Flash 页",clear:"清空 RAM 候选并恢复原始测速",on:"开启有感速度 PI 测速补偿"}[action];
      if(!window.confirm(desc+"？\n"+(action==="clear"?"":description(values.length?values:b.values)+" °\n")+"需已停机。模型没有独立角度基准，离线波形不能保证闭环改善。"))return;
    }
    busy=true;paint();msg.textContent="正在核对板端…";
    try{
      const result=await invoke(ep,action,b?.tag||0,values);
      if(ep===epoch){board=result;msg.textContent=action==="read"?"读取完成":"操作已回读确认";}
    }catch(e){if(ep===epoch){board=null;msg.textContent=String(e);}}
    finally{busy=false;paint();}
  }
  const colors=["#138b91","#d67920","#8269c6","#a94b79","#68a632","#4690c8","#af7655"];
  function plot(title,series,labels,unit,bars=false){
    const w=450,h=160,x=i=>44+388*i/(bars?series[0].length:series[0].length-1);
    const peak=Math.max(.01,...series.map(row=>row.reduce((mx,v)=>Math.max(mx,Math.abs(v)),0))),low=bars?0:-peak;
    const y=v=>12+117*(peak-v)/(peak-low);
    let s='<article><b>'+title+'</b><svg viewBox="0 0 '+w+' '+h+'">';
    for(const v of [low,(peak+low)/2,peak])s+='<path d="M44 '+y(v)+'H435" stroke="currentColor" opacity=".2"/><text x="40" y="'+(4+y(v))+'" text-anchor="end">'+fmt(v,1)+'</text>';
    series.forEach((a,i)=>{
      const color=colors[i];
      if(bars)a.forEach((v,j)=>{s+='<rect fill="'+color+'" x="'+(x(j)+.5+i*3.6)+'" width="3.3" y="'+y(v)+'" height="'+(129-y(v))+'"><title>'+(j+1)+' 阶 '+fmt(v,3)+'</title></rect>';});
      else s+='<polyline fill="none" stroke="'+color+'" stroke-width="1.65" points="'+a.map((v,j)=>x(j)+","+y(v)).join(" ")+'"/>';
    });
    labels.forEach((v,i)=>{
      if(labels.length>9&&i%Math.ceil(labels.length/9)&&i!==labels.length-1)return;
      s+='<text text-anchor="middle" x="'+(bars?x(v-1)+4:44+i*388/(labels.length-1))+'" y="148">'+v+'</text>';
    });
    return s+'</svg><small>'+unit+'</small></article>';
  }
  function refresh(){
    const rows=report.cycles,selected=rows[Number($("#fitSeg").value)],c=coeff();
    const data=EM.preview(selected,c);
    const twin=rows.find(x=>x.rpm===-selected.rpm&&!x.on),angles=["0°","90°","180°","270°","360°"];
    const rms=rows.filter(x=>!x.on).map(x=>x===selected?data:EM.preview(x,c,false));
    const worse=rms.filter(x=>x.peak1>x.peak0).length;
    $(".fit-preview").textContent="峰偏 "+fmt(data.peak0)+" → "+fmt(data.peak1)+" RPM　·　±"+fmt(data.limit,4)+" RPM 内 "+fmt(data.pass0)+"% → "+fmt(data.pass1)+"%　·　同步 RMS "+fmt(data.beforeRms)+" → "+fmt(data.afterRms)+" RPM　·　"+worse+"/"+rms.length+" 段峰偏增大";
    $(".fit-plots").innerHTML=plot("机械角叠加　·　RPM",[selected.speed,...twin?[twin.speed]:[]],angles,twin?"蓝绿 当前段　橙 同速反向段（保留符号，去均值）":"仅当前段（保留符号，去均值）")+
      plot("修正后残差曲线　·　RPM",[selected.speed,data.after],angles,"蓝绿 原测速纹波　橙 离线候选纹波")+
      plot("阶次频谱　·　RPM",[0,1].map(i=>data.bars.map(pair=>pair[i])),[2,8,16,24,32,40,48],"蓝绿 原幅值　橙 离线候选幅值",true)+
      plot("留出验证残差　·　等效 mA",report.fit.fits.map(f=>f.residual.map(z=>Math.hypot(...z.diffs)/Math.SQRT2)),report.fit.pairs,"各颜色对应上表，横轴为绝对转速 RPM");
    paint();
  }
  function render(){
    const fit=report?.fit;
    box.oninput=null;
    if(!fit?.fits){
      box.textContent=fit?.issue||"请先在性能分析中选择组 9 数据。关闭抗齿槽，固定负载和阻尼，至少三档正反等速，每段稳定 0.5 秒后再记录两整圈。";
      paint();return;
    }
    box.innerHTML='<h3>正反转自动辨识　·　'+fit.pairs.join(" / ")+' RPM</h3>'+
      '<div class="fit-scroll"><table class="fit-orders"><thead><tr><th>选用</th><th>候选幅值 °</th><th>相位 °</th><th>正反差 °</th><th>跨速差 °</th><th>留出误差</th><th>可信度筛选</th><th>应用比例</th></tr></thead><tbody>'+
      fit.fits.map((f,i)=>'<tr><td><label><input id="fit'+f.k+'" type="checkbox" '+(f.ok?(f.k===8?'checked':''):'disabled')+'> <b style="color:'+colors[i]+'">'+f.k+' 阶</b></label></td>'+
        '<td>'+fmt(f.amp,5)+'</td><td>'+fmt(f.phase,1)+'</td><td>'+fmt(f.reverseDelta,1)+'</td><td>'+fmt(f.speedDelta,1)+'</td><td>'+fmt(100*f.error,1)+'%</td><td>'+(f.reason||"通过")+'</td>'+
        '<td><input aria-label="'+f.k+' 阶应用比例" id="ratio'+f.k+'" type="range" min="0" max="100" step="1" value="25" '+(f.ok?'':'disabled')+'><output id="pct'+f.k+'">25%</output></td></tr>').join("")+'</tbody></table></div>'+
      '<p>每次留出一档验证。需留出误差 ≤25%，正反转相位差 ≤30°，跨速度最大相位差 ≤20°，角采样与幅值合规。以机械零点余弦为相位基准，机械增益假设 10 万 RPM/(A·s)。</p>'+
      '<div class="fit-tools"><select id="fitSeg">'+report.cycles.map((s,i)=>'<option value="'+i+'" '+(s.on?'disabled':'')+'>'+s.rpm+' RPM · '+fmt(s.start)+' s</option>').join("")+'</select> <small>±0.5% 合格率和峰偏按整段稳态采样点统计。离线预览仅估算测速变化，不预测闭环轴速。</small></div>'+
      '<p class="fit-preview"></p><div class="fit-plots"></div>';
    $("#fitSeg").value=String(report.cycles.findIndex(x=>x.rpm===fit.pairs.at(-1)&&!x.on));
    box.oninput=()=>{
      for(const f of fit.fits)$("#pct"+f.k).textContent=$("#ratio"+f.k).value+"%";
      refresh();
    };
    refresh();
  }
  dialog.onclick=e=>{
    if(e.target.dataset.fit)transact(e.target.dataset.fit);
    if(e.target.hasAttribute("data-close"))dialog.close();
  };
  window.EncoderLab={
    link(ep){if(epoch!==ep){epoch=ep;board=null;test.textContent=msg.textContent="";paint();window.CogLab?.link(ep);}},
    async sweep(start,toast){
      if(epoch==null){toast("需连接 3.3.0 及以上 USB JustFloat");return;}
      if(start&&!window.confirm("仅限空载固定台架。确认电机已在有感速度模式稳定 +400 RPM，区域清空，可独立断电。\n将叠加 ±20 RPM，10～140 Hz，共 28 秒。断开 USB 不会停机。结束后仍保持 400 RPM。确认开始？"))return;
      try{
        await invoke(epoch,start?"startSweep":"cancelSweep");
        toast(start?"扫频已开始 · 约 28 秒 · 完成后读取当前组":"已撤销扫频，基础转速保持不变");
      }catch(e){toast(String(e));}
    },
    verify(ep){if(ep==null)throw Error("组 10 需要 3.3.0 及以上和 USB JustFloat");return invoke(ep);},
    update(z){report=z;render();},
    open(){if(!box.textContent)render();paint();dialog.showModal();}
  };
})();

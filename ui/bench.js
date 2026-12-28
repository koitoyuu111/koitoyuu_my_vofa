/* 4310 测试控制器。测试只作用于已经使能的对应模式，不保存设置。 */
(function(root){
  "use strict";
  const tests={
    current:[2,"电流阶跃","有感电流模式，Id、Iq 目标均为 0，齿槽关，转速小于 5 RPM。将覆盖板端上次捕获，施加 0.30 A 的 Id 脉冲约 8 ms，自动回零。按 20 kHz 波形估算等效带宽。"],
    speed:[3,"速度扫频","有感速度模式，关闭齿槽，+400 RPM 稳定至少 0.5 秒。叠加 ±20 RPM，10～140 Hz 共 14 档，约 28 秒。结束仍保持 400 RPM。"],
    cog:[9,"齿槽对照","有感速度模式，60～800 RPM 正转或反转稳速，齿槽关闭，已有有效表且比例非零。先关 4 秒，再临时开 4 秒，结束恢复关闭并保持基速。"],
    encoder:[10,"编码器补偿","有感速度模式，60～800 RPM 正转或反转稳速，需已载入同向系数。采集 4 秒，比较同时上报的原始与修正测速。保持当前开关和转速。"],
    position:[11,"位置往返","位置模式手动使能并到位。相对原目标往返 3 次，每端停留 500 ms，结束保持原目标。"],
    ff:[11,"速度前馈","位置模式手动使能并到位。先用当前前馈往返 3 次，再用第二档往返 3 次。结束保持原目标，第二档仅本次生效。"]
  };
  const check=(ok,msg)=>{if(!ok)throw Error(msg);};
  const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  // 时间锚点须仍在同一组、同一连续段内。只截取本轮原始列，避免误用旧扫频或往返。
  function cut(buf,group,anchor){
    const n=(buf.byteLength-8)/56;
    check(Number.isInteger(n)&&n>2&&new Uint32Array(buf,0,1)[0]===group,"当前上报组不匹配");
    const t=new Float64Array(buf,8,n);
    const start=t.lastIndexOf(anchor);
    check(start>=0&&start<n-2,"录波已切段、被清空或超出缓存，本次无法分析");
    const len=n-start,out=new ArrayBuffer(8+56*len);
    new Uint32Array(out,0,2).set([group,0]);
    new Float64Array(out,8,len).set(t.subarray(start));
    for(let i=0;i<12;i++)new Float32Array(out,8+len*(8+4*i),len).set(new Float32Array(buf,8+n*(8+4*i),n).subarray(start));
    return out;
  }
  const pretty=x=>Number(x.toFixed(6));
  const display=v=>["关","开"][v[0]&1]+" · "+v[2]/10+"% · "+v[3]+" µs，测速"+["关","开"][(v[0]>>1)&1]+
    "，位置补偿"+["关","仅测速","仅机械角","测速与机械角"][v[0]>>2]+"，速度前馈 "+pretty(v[1]);
  function createBench({invoke,switchPage,switchGroup,ask,showToast}){
    const $=id=>document.getElementById(id);
    const note=(id,msg,bad=false)=>{$(id).textContent=msg;$(id).classList.toggle("dev-bad",bad);};
    let epoch=null,serial=0,board=null,writing=false,running=false,kind="current";
    const cmd=(ep,action,expected=0,values=[],confirmed=false)=>
      invoke("bench_board",{epoch:ep,action,expected,values,confirmed});
    const fields=["cpCog","cpEncoder","cpPosition","cpFF","cpRatio","cpDelay"].map($);
    function draft(){
      const [cg,en,pos,ff,scale,delay]=fields.map(el=>Number(el.value));
      return [cg+2*en+4*pos,Math.fround(ff),Math.round(scale*10),delay];
    }
    const changed=()=>board&&draft().some((v,i)=>v!==board.values[i]);
    function lock(){
      const editable=!writing&&!running&&(board?.flags&1);
      fields.forEach(el=>el.disabled=!editable);
      $("cpRead").disabled=writing||running;
      $("cpApply").disabled=!editable||!changed()||fields.some(el=>!el.checkValidity());
      $("cpSave").disabled=!editable||!!changed()||!!(board?.flags&4);
      for(const el of [$("btStart"),$("btGroup"),$("btAngle"),$("btFF"),...$("btChoices").children])el.disabled=writing||running;
    }
    function paint(b){
      board=b;
      const flags=b?.flags||0;
      const v=b?.values;
      const vals=v?[v[0]&1,(v[0]>>1)&1,v[0]>>2,Number(v[1].toPrecision(8)),v[2]/10,v[3]]:[];
      fields.forEach((el,i)=>el.value=vals[i]??"");
      $("cpLive").textContent=b?"板端 RAM · 齿槽"+display(v):"";
      $("cpCogInfo").textContent=b?[(flags&32)?"校准有效":"校准无效",(flags&8)?(flags&128)?"齿槽表已保存":"齿槽表仅 RAM 或校准有变化":"无有效齿槽表"].join(" · "):"";
      $("cpFitInfo").textContent=b?(flags&16)?(flags&64)?"同向拟合已保存":"同向拟合仅 RAM，请单独保存系数":"无同向编码器拟合":"";
      lock();
    }
    fields.forEach(el=>el.oninput=lock);
    async function config(action){
      if(writing||running)return;
      const ep=epoch,old=board,values=draft(),save=action==="save",read=action==="read";
      if(ep==null)return note("cpStatus","请连接 3.6.0～3.9.1 固件的 USB JustFloat 串口",true);
      if(!read&&(!(old?.flags&1)||fields.some(el=>!el.checkValidity())))return;
      writing=true;lock();
      try{
        if(read&&changed()&&!await ask("重新读取","替换尚未应用的补偿编辑？","读取"))return;
        if(!read&&!await ask(save?"永久保存补偿与前馈":"停机应用到 RAM","齿槽"+display(values)+
          (save?"\n仅将这六项写入 Flash，下次上电校验匹配后恢复。请保持停机和供电。":"\n请核对当前标定与补偿方向。本次不写 Flash。"),save?"确认写入 Flash":"确认应用"))return;
        if(ep!==epoch||old!==board)return;
        note("cpStatus","正在核对板端…");
        const b=await cmd(ep,action,old?.tag??0,read?[]:values,!read);
        if(ep!==epoch)return;
        paint(b);
        note("cpStatus",(save?"Flash 写入回读一致":read?"已读取":"已应用至 RAM")+"  ·  "+(b.flags&1?"已停机":"运行中或受限，仅查看")+"  ·  "+
          (b.flags&4?"与已保存配置一致":b.flags&2?"与已保存配置不同":"尚未保存配置"));
      }catch(e){if(ep===epoch){paint(null);note("cpStatus",String(e),true);}}
      finally{writing=false;lock();}
    }
    $("cpRead").onclick=()=>config("read");$("cpApply").onclick=()=>config("apply");$("cpSave").onclick=()=>config("save");

    const add=(tag,parent,text)=>{const el=document.createElement(tag);el.textContent=text;parent.append(el);return el;};
    let baseline=null;
    const reports=new Map();
    function result(r){
      const box=$("btResult");box.hidden=!r;box.replaceChildren();
      if(!r)return;
      const head=add("header",box,"");add("h3",head,r.title);
      if(r.encoder){
        const pin=add("button",head,baseline?"清除对照基线":"设为开关对照基线");
        pin.className="btn";
        pin.onclick=()=>{baseline=baseline?null:r.encoder;result(r);};
      }
      const copy=add("button",head,"复制结果");copy.className="btn";
      copy.onclick=async()=>{
        try{await navigator.clipboard.writeText([r.title,...[r.headers,...r.rows].map(row=>row.join("\t")),...r.notes].join("\n"));showToast("已复制结果");}
        catch{showToast("无法使用剪贴板，请手动选择表格");}
      };
      const table=add("table",box,"");
      for(const row of [r.headers,...r.rows]){
        const tr=add("tr",table,"");
        for(const x of row)add(row===r.headers?"th":"td",tr,x);
      }
      for(const text of r.notes)add("p",box,text);
    }
    function choose(k){
      if(running)return;
      kind=k;
      for(const b of $("btChoices").children)b.setAttribute("aria-pressed",String(b.dataset.kind===k));
      const [g,title,help]=tests[k];
      $("btTitle").textContent=title;
      $("btHelp").textContent=help;
      $("btAngleField").hidden=g!==11;
      $("btFFField").hidden=k!=="ff";
      $("btGroup").textContent="切到组 "+g;
      note("btStatus","需 USB JustFloat 和 3.6.0～3.9.1 固件。请先设置模式并手动使能，断开通信不会停机。");
      result(reports.get(k));
    }
    for(const [k,[,name]] of Object.entries(tests)){
      const b=add("button",$("btChoices"),name);b.className="btn";b.dataset.kind=k;b.onclick=()=>choose(k);
    }
    $("btWork").onclick=()=>switchPage("workbench");
    $("btGroup").onclick=async()=>{
      try{
        check(epoch!=null,"请先连接设备");
        await switchGroup(tests[kind][0]);
      }catch(e){note("btStatus",String(e),true);}
    };
    $("btStop").onclick=async()=>{
      ++serial;
      const ep=epoch;
      try{
        check(ep!=null,"连接已断开，无法发送停止");
        await cmd(ep,"stop");
        note("btStatus","停止已发送，请核对设备状态。");
      }catch(e){note("btStatus",String(e),true);}
    };
    async function run(){
      if(running||writing)return;
      const ep=epoch,id=++serial,k=kind,[g,title,help]=tests[k];
      const guard=()=>check(ep===epoch&&serial===id,"会话已变更或已取消");
      const status=async()=>{
        guard();
        for(let attempt=0;;attempt++){
          try{
            const s=await cmd(ep,"status");guard();
            check(s.running&&s.group===g,"请先切到组 "+g+" 并在工作区手动使能指定模式");
            return s;
          }catch(e){
            if(attempt>=2||!String(e).includes("查询进行中"))throw e;
            await wait(100);guard();
          }
        }
      };
      const angle=$("btAngle").valueAsNumber,ff=$("btFF").valueAsNumber;
      const prog=$("btProgress");
      let launched=false;
      try{
        check(ep!=null,"请先连接设备");
        running=true;lock();result(null);reports.delete(k);
        note("btStatus","正在检查运行条件…");
        const b=await status();
        let servo,description=help;
        const mask={current:1,cog:2,encoder:4}[k];
        if(mask)check((b.ready&mask)&&!b.remaining,"板端条件未满足。"+help);
        if(g===11){
          servo=await window.ServoLab.read(ep);guard();
          check(servo.position&&servo.running&&!servo.auto&&servo.group===11&&servo.phase===5,"请选择位置模式，等待到位后再开始");
          check(Number.isInteger(angle)&&Math.abs(angle)>=1&&Math.abs(angle)<=90&&Math.abs(servo.goal+angle)<=5760,"偏移须为 ±1～90 整度，终点须在 ±5760° 内");
          if(k==="ff")check($("btFF").checkValidity()&&Number.isFinite(ff)&&Math.abs(ff-servo.cfg[3])>=.0005,"请输入与当前值不同的第二档前馈，范围 0～1，最多三位小数");
          description+="\n"+pretty(servo.goal)+"° ↔ "+pretty(servo.goal+angle)+"°，限速 "+servo.cfg[1]+" RPM，前馈 "+pretty(servo.cfg[3])+(k==="ff"?" → "+ff:"");
        }
        if(k==="speed")check(b.rpm===400&&!b.sweeping,"请确认 +400 RPM 且没有扫频正在运行");
        if(k==="encoder"||k==="cog")description+="\n当前目标 "+b.rpm+" RPM。";
        guard();
        if(!await ask("开始"+title+"？",description+"\n请确认空载台架固定、行程允许、旋转区域清空并可独立断电。断开通信不会停机。","确认开始")){
          guard();note("btStatus","已取消，未启动测试。");return;
        }
        guard();
        const start=await status();
        check(!mask||(start.ready&mask),"板端条件变化，请重新检查");
        if(g!==11&&g!==2)check(start.rpmBits===b.rpmBits,"目标转速已变更");
        if(g!==2)check(Number.isFinite(start.time),"当前组无实时波形");
        guard();
        prog.hidden=false;prog.value=0;
        let data,model;
        if(k==="encoder"){
          model=await invoke("encoder_fit",{epoch:ep,action:"read",expected:0,values:[],confirmed:false});
          guard();
        }
        if(k==="current"){
          note("btStatus","正在捕获 20 kHz 阶跃并读取 192 拍…");
          const pulse=await cmd(ep,"pulse",0,[],true);
          guard();prog.value=.35;
          data=await invoke("current_trace",{epoch:ep,action:"read"});
          check(data.id===pulse.capture&&data.state===3&&data.rows[data.trigger]?.[0]>.29,"捕获已被替换");
        }else{
          const estimate=g===11?(k==="ff"?12:6)*(.6+Math.abs(angle)/(6*servo.cfg[1])+servo.cfg[1]/servo.cfg[2]):k==="speed"?28:k==="cog"?8:4;
          if(g===11){
            launched=true;
            await invoke("servo_board",{epoch:ep,action:k==="ff"?"pair":"return",before:servo.cfg,
              values:k==="ff"?[angle,servo.goal,ff]:[angle,servo.goal],confirmed:true});
          }else if(k==="speed"){
            launched=true;
            await invoke("encoder_fit",{epoch:ep,action:"startSweep",expected:0,values:[],confirmed:true});
          }else if(k==="cog"){
            launched=true;await cmd(ep,"cog",b.rpmBits,[],true);
          }
          const clock=performance.now();
          let last=start.time;
          while(true){
            await wait(350);
            const s=await status();
            check(Number.isFinite(s.time)&&s.time>last,"采样中断，请检查上报和设备状态");
            last=s.time;
            if(g!==11)check(s.rpmBits===start.rpmBits,"转速目标变化，已取消分析");
            const elapsed=(performance.now()-clock)/1000;
            prog.value=Math.min(.99,elapsed/estimate);
            note("btStatus",title+" · 已采集 "+elapsed.toFixed(1)+" s · 请勿切换组或修改设置");
            check(elapsed<Math.max(45,estimate*2+8),"超时，请手动核实运行状态");
            if(g===11){
              check(s.phase<=5&&s.phase>0,"位置状态异常");
              if(!s.auto){check(s.phase===5,"位置试验中断");break;}
            }else if(k==="speed"&&!s.sweeping){check(elapsed>26,"扫频提前结束");break;}
            else if(k==="cog"&&!s.remaining){check(elapsed>7.6,"齿槽对照提前结束");break;}
            else if(k==="encoder"){check(s.ready&4,"编码器测试条件变化");if(elapsed>=4)break;}
          }
          guard();
          data=cut(await invoke("motor_snapshot"),g,start.time);
        }
        guard();
        let report=root.BenchMetrics.analyze(k,{data,ff:k==="ff"?[servo.cfg[3],ff]:servo?.cfg[3]});
        if(k==="encoder"){
          const entry={data:root.MotorAnalysis.snapshot(data),tag:model.tag,dir:model.flags&32};
          const [r]=entry.data.diagnosis;
          check(entry.data.diagnosis.length===1&&r.acc.lengthMs>=3000,"编码器样本中断或稳速不足");
          if(baseline){
            const prev=baseline.data.diagnosis[0];
            if(baseline.tag===entry.tag&&baseline.dir===entry.dir&&r.rpm===prev.rpm&&prev.on!==r.on){
              report=root.BenchMetrics.analyze(k,[baseline,entry]);
              report.notes.push("已使用手动固定的同向、同速、同拟合基线。");
            }else report.notes.push("未与基线配对，请检查转速、拟合和开关。");
          }
          report.encoder=entry;
          report.notes.push(baseline?"已固定基线，清除后可重新选择。":"可设为基线。停机切换测速补偿后，保持本次连接和相同工况再测一次，自动对照两次闭环数据。");
        }
        report.notes.unshift(new Date().toLocaleString()+" · 本轮组 "+g+" · "+(g===11?"限速 "+servo.cfg[1]+" RPM · 加速度 "+servo.cfg[2]+" RPM/s":"USB JustFloat"));
        reports.set(k,report);result(report);
        note("btStatus","测试完成 · "+(g===11?"保持原位置目标":g===2?"脉冲已结束，仍使能":"仍保持原转速")+"，需要停机请点「停止电机」。");
      }catch(e){
        if(id===serial)note("btStatus",String(e)+(launched?"。请核对电机状态，未确认停止。":""),true);
      }finally{running=false;prog.hidden=true;lock();}
    }
    $("btStart").onclick=run;
    choose(kind);paint(null);note("cpStatus","请连接 3.6.0～3.9.1 固件并读取配置。");
    return {link(ep){
      if(ep===epoch)return;
      epoch=ep;++serial;baseline=null;reports.clear();result(null);paint(null);
      note("cpStatus","设备连接变化，请重新读取配置。");
      note("btStatus",ep==null?"连接已断开，无法确认停机。":"请按上方条件准备，测试不会自动使能。");
    }};
  }
  if(typeof module!=="undefined")module.exports={cut,tests,createBench};
  else root.createBench=createBench;
})(globalThis);

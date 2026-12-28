const test=require("node:test"), assert=require("node:assert/strict");
global.window=global;
require("../ui/foc4310.js");
const M=require("../ui/motor-analysis.js");
const header="time_s,"+Foc4310.GROUPS[5].channels.map(c=>c[0]+" ("+c[2]+")").join(",");
const row=(i,phase=52,angle=1)=>[i/1000,angle*Math.PI/180,359*Math.PI/180,(angle+1)*Math.PI/180,
  -201,-200,3,phase,.012,1,.01,-200,90];
const csv=rows=>M.csv([header,...rows.map(r=>r.join(","))].join("\n"));
test("组 5 在 ±π 环绕时正确统计角差，切换只按真实阶段",()=>{
 const rows=Array.from({length:420},(_,i)=>row(i,i<100?51:52));
 const z=csv(rows);
 assert.equal(z.used,420);
 assert.deepEqual(z.rows.map(r=>r.count),[100,200,120]);
 assert.equal(z.transitions.length,1);
 for(const r of z.rows){
   assert(Math.abs(r.rms-2)<1e-6 && Math.abs(r.bias-2)<1e-6);
   assert.equal(r.speedRms,1);
   assert.equal(r.speed,-200);
 }
 const n=rows.length,b=new ArrayBuffer(8+56*n);
 new Uint32Array(b,0,2).set([5,0]);
 new Float64Array(b,8,n).set(rows.map(r=>r[0]));
 for(let k=0;k<12;k++)new Float32Array(b,8+n*(8+4*k),n).set(rows.map(r=>r[k+1]));
 const live=M.snapshot(b);
 assert.deepEqual(live.rows.map(r=>r.count),z.rows.map(r=>r.count));
 assert(Math.abs(live.rows[1].rms-2)<.0001);
});
test("无效编码器、停机、时间断点分开处理，禁止把旧 Park 角当作编码器",()=>{
 const rows=[row(0,50),row(1),row(2),row(3),row(4),row(100),row(101,54)];
 rows[2][2]=-1;rows[2][3]=-4;
 const z=csv(rows);
 assert.equal(z.invalid,1);assert.equal(z.skipped,2);
 assert.deepEqual(z.rows.map(r=>r.count),[1,2,1]);
 assert.throws(()=>M.csv(header.replace("编码器实测电角度","Park实际电角度")),/旧组/);
 rows[1][7]=0;assert.throws(()=>csv(rows),/控制阶段/);
 rows[1][7]=52;rows[1][3]=100;assert.throws(()=>csv(rows),/电角差/);
});
test("旧版组 5 迁移保留用户配色与命名，接管后仍有独立实测电角",()=>{
 const p={status_decode:{}};Foc4310.applyGroupToProfile(p,5);
 p.channels[6].alias="pll_err";p.channels[1].name="Park实际电角度";
 p.channels[1].alias="wt";p.channels[2].name="我改过的名称";p.channels[2].unit="RPM 或 rad";
 p.channels[1].color="#654321";
 Foc4310.upgradeSmo(p);
 assert.equal(p.channels[1].alias,"enc_th");assert.equal(p.channels[1].color,"#654321");
 assert.equal(p.channels[2].name,"我改过的名称");assert.equal(p.channels[2].unit,"rad");
 assert.equal(p.status_decode.state_enum_map[52].label,"SMO 接管");
 assert.deepEqual(p.channels.slice(0,5).map(c=>c.plot_id),["plot_1","plot_1","plot_2","plot_3","plot_3"]);
});

test("组 5 预设提供六位状态色，PLL 默认值与固件一致",()=>{
 const g=Foc4310.GROUPS[5];
 for(const item of Object.values(g.stateEnum))assert.match(item.color,/^#[a-f0-9]{6}$/i);
 assert.equal(Foc4310.CMD_CATALOG.find(c=>c.id===0x6a).defVal,58.8);
 assert.equal(Foc4310.CMD_CATALOG.find(c=>c.id===0x6b).defVal,5240);
});

test("组 5 剔除启动静止，识别稳速并从跨零电角中提取二阶、十二阶幅值",()=>{
 const rows=Array.from({length:3500},(_,i)=>{
   const a=Math.max(0,i-200)/1000*3*2*Math.PI,angle=a*14%(2*Math.PI);
   const e=i<200?2.8:(4*Math.sin(2*a)+1.5*Math.sin(12*a))*Math.PI/180;
   return [i/1000,(angle+e+2*Math.PI)%(2*Math.PI),angle,e,180,i<200?0:180,3,51,.01,0,0,0,-1];
 });
 const z=csv(rows);
 assert.equal(z.stationary,200);assert.equal(z.used,3300);
 assert(z.rows[0].peak<6);assert.equal(z.events.length,0);
 assert(Math.abs(z.spectra[0].amp[1]-4)<.01);
 assert(Math.abs(z.spectra[0].amp[3]-1.5)<.015);
});
test("组 13 正反转、目标变化、反馈保护与无效编码器",()=>{
 const h="time_s,"+Foc4310.GROUPS[13].channels.map(c=>c[0]).join(",");
 for(const dir of [1,-1]){
  const rows=Array.from({length:550},(_,i)=>[i/1000,dir*200,dir*(i<120?170:i<180?100:i<240?220:200),
    200,200,.12,.23,.34,.45,.01,.1,.04,i<100?62:i<200?64:i===549?66:65]);
  const run=()=>M.csv([h,...rows].join("\n"));
  const z=run(),e=z.events[0];
  assert.equal(e.drop,70);assert.equal(e.high,dir*220);assert(Math.abs(e.over-10)<.001);
  assert.equal(e.end,"反馈保护");assert(Math.abs(e.recovery-140)<1e-6);
  assert.equal(z.rows[1].d,.34);assert.equal(z.rows[1].q,.45);
  rows[225][1]=0;assert.equal(run().events[0].end,"改目标");
  rows[125][12]=-64;assert.equal(run().events[0].end,"参考无效");assert.equal(run().events[0].recovery,null);
  rows[100][12]=-64;assert.equal(run().events.length,0);
 }
});
test("组 5 无参考平台时保留短接管的掉速，不猜最终转速",()=>{
 const rows=Array.from({length:300},(_,i)=>row(i,i>=100&&i<200?52:51));
 rows[140][5]=-110;
 const z=csv(rows);
 assert.equal(z.events[0].drop,90);assert.equal(z.events[0].target,null);
 assert.equal(z.events[0].over,null);assert.equal(z.events[0].end,"I/F 强拖");
});

test("组 13 交还与保护只回溯连续有效帧，旧工程保留自定义项",()=>{
 const p={operating_mode:"grp_13",channels:[]};
 p.channels[11]={alias:"sl_phase",enum_map:{65:{label:"闭环实测"}}};
 Foc4310.upgradeSmo(p);
 assert.equal(p.channels[11].enum_map[65].label,"闭环实测");
 assert.equal(p.channels[11].enum_map[76].label,"低速确认超时");
 const h="time_s,"+Foc4310.GROUPS[13].channels.map(c=>c[0]).join(",");
 const rows=Array.from({length:220},(_,i)=>[i/1000,200,180,190,200,.1,i===99?9:i===170?2:.2,.2,.3,.1,.05,.04,
   i<150?65:i<200?67+Math.floor((i-150)/13):-76]);
 const read=()=>M.csv([h,...rows].join("\n"));
 const z=read();assert.equal(z.faults.length,1);
 assert.equal(z.faults[0].before.peak,2);assert.equal(z.faults[0].before.label,"低速确认");
 assert.equal(z.faults[0].before.rpm,180);assert.equal(z.rows.length,5);
 rows[199][12]=-70;assert.equal(read().faults[0].before,null);
 rows[199][12]=70;rows.splice(179,21);assert.equal(read().faults[0].before,null);
});

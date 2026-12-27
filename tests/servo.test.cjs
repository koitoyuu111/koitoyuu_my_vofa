const test=require("node:test"),assert=require("node:assert/strict");
global.window=global;
require("../ui/foc4310.js");
require("../ui/workbench-commands.js");
require("../ui/servo.js");
const M=require("../ui/motor-analysis.js"),W=WorkbenchCommands;
test("angle ranges keep single-turn degrees separate from signed travel",()=>{
  assert.deepEqual(W.angleRange(0x57,0).slice(0,3),[0,360,.1]);
  assert.deepEqual(W.angleRange(0xd4,0).slice(0,2),[-5760,5760]);
  assert.deepEqual(W.angleRange(0xd5,-5).slice(0,2),[-90,90]);
  assert.deepEqual(W.angleRange(0xd5,-120).slice(0,2),[-5760,5760]);
  assert.deepEqual(W.angleRange(0xd6,0).slice(0,2),[-90,90]);
  assert.equal(W.position(360,"°"),0);
  assert.equal(W.position(-90,"°"),1.5*Math.PI);
});
test("slider release only requests single-turn confirmation once in the same session",()=>{
  const bar={setAttribute(){},setPointerCapture(){},get valueAsNumber(){return Number(this.value);}};
  const box={children:[{},{},{},bar],getClientRects:()=>[{}],isConnected:true};
  const input={value:"0",get valueAsNumber(){return Number(this.value);},addEventListener(){},dispatchEvent(){}};
  const old=global.document;
  global.document={createElement:()=>box,hidden:false};
  try{
    let id=0x57, unit="°", session=1, clicks=0;
    const sync=W.angleSlider({append(){}},input,()=>id,()=>unit,()=>session,()=>clicks++);
    const e={pointerId:1,isPrimary:true,button:0};
    function drag(){
      bar.onpointerdown(e);
      for(const v of [45,60,90]){bar.value=String(v);bar.oninput();}
    }
    drag();assert.equal(input.value,"90");assert.equal(clicks,0);
    bar.onpointerup(e);bar.onpointerup(e);assert.equal(clicks,1);
    drag();session++;bar.onpointerup(e);
    drag();bar.onpointercancel();bar.onpointerup(e);
    drag();bar.onblur();bar.onpointerup(e);
    drag();box.isConnected=false;bar.onpointerup(e);box.isConnected=true;
    bar.onkeydown();bar.oninput();bar.onpointerup(e);
    assert.equal(clicks,1);
    unit="rad";drag();assert.ok(Math.abs(input.valueAsNumber-Math.PI/2)<1e-9);
    sync();bar.onpointerup(e);
    for(id of [0xd4,0xd5,0xd6]){sync();drag();bar.onpointerup(e);}
    assert.equal(clicks,1);
  }finally{global.document=old;}
});
function record(){
  const header=["time_s",...Foc4310.GROUPS[11].channels.map(c=>c[0]+" ("+c[2]+")")];
  const rows=[header];
  for(let k=0;k<1300;k++){
    const a=k<100?0:Math.floor((k-100)/200)+1, i=(k-100)%200;
    const target=a%2?370:350;
    const x=!a?350:target+(a%2?-20:20)*Math.max(0,1-i/50);
    const p=!a||i>=70?5:2;
    rows.push([k/1000,target,x,x,0,target-x,0,0,0,0,.1,-.2,p]);
  }
  return rows;
}
test("position group 11: wrapped zero, repeated signed steps, settling, peak current",()=>{
  const rows=record(),z=M.csv(rows.map(r=>r.join(",")).join("\n"));
  assert.equal(z.moves.length,6);
  assert.equal(z.repeat.length,2);
  assert.equal(z.repeat[0].count,3);
  assert.ok(Math.abs(z.moves[0].rise-40)<1e-6);
  assert.equal(z.moves[0].error,0);
  assert.equal(z.moves[0].imax,.2);
  assert.equal(z.moves[1].over,0);
  assert.ok(Math.abs(z.moves[0].settle[0]-50)<1e-6);
  const n=rows.length-1,buf=new ArrayBuffer(8+56*n);
  new Uint32Array(buf,0,2).set([11,0]);
  new Float64Array(buf,8,n).set(rows.slice(1).map(r=>r[0]));
  for(let k=0;k<12;k++)new Float32Array(buf,8+n*(8+4*k),n).set(rows.slice(1).map(r=>r[k+1]));
  assert.equal(M.snapshot(buf).moves.length,6);
});
test("skip gaps, incomplete tail and faulted samples, reject mismatched channel map",()=>{
  const rows=record().slice(0,151);
  let z=M.csv(rows.join("\n"));
  assert.equal(z.moves[0].error,null);
  rows[101][0]=0.2;
  rows[149][12]=11;
  z=M.csv(rows.join("\n"));
  assert.equal(z.moves.length,0);assert.equal(z.faults.length,1);
  rows[100][4]=2;
  assert.throws(()=>M.csv(rows.join("\n")),/位置通道/);
});
test("position controls and session checks",async()=>{
  assert.equal(W.seed(0x59).values.value,480);
  assert.equal(W.seed(0x5a).values.value,60);
  for(const n of [0xd4,0xd5,0xd6]){
    const p=W.parse(W.seed(n).template);
    assert.throws(()=>W.checkAuto(W.encode(p,{value:1}),p));
  }
  const log=[],board={position:true,running:true,phase:5,group:11,goal:300,cfg:[480,60,900,0,0,0]};
  global.__TAURI__={core:{invoke:async(k,x)=>{log.push(x.action);return board;}}};
  ServoLab.link(6);global.confirm=()=>false;
  assert.equal(await ServoLab.motion(6,0xd6,30,()=>{}),false);
  assert.deepEqual(log,["read"]);
  global.confirm=()=>true;
  await ServoLab.motion(6,0xd6,30,()=>{});
  assert.deepEqual(log,["read","read","return"]);
  ServoLab.link(null);await assert.rejects(ServoLab.motion(6,0xd6,30,()=>{}));
});

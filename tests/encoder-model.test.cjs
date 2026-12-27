const test=require("node:test"),assert=require("node:assert/strict"),E=require("../ui/encoder-model.js");
test("seven signed harmonics require direction and held-out speed agreement",()=>{
  const rows=[-800,-600,-400,400,600,800].map(rpm=>({
    rpm,cycles:10,dir:1,damping:0,on:0,
    features:E.orders.map(k=>({iq:[0,0],acc:[-((rpm*k*Math.PI/30)**2)*.003/6,0]}))
  }));
  assert.equal(E.identify(rows).fits.filter(f=>f.ok).length,7);
  rows[0].features[5].sparse=true;
  for(const r of rows) if(r.rpm<0)r.features[2].acc[0]*=-1;
  const z=E.identify(rows);
  assert.equal(z.fits[2].ok,false);
  assert.equal(z.fits[5].ok,false);
  assert.equal(z.fits[6].ok,true);
  assert.ok(E.identify(rows.slice(1)).issue);
});
test("limits, legacy selection and peak preview",()=>{
  const v=Array(14).fill(0);v[12]=.01;
  assert.equal(E.validate(v),"");assert.ok(E.validate(v,true));
  v[12]=.03;assert.ok(E.validate(v));v[12]=.02;v[0]=.6;assert.ok(E.validate(v));
  const row={rpm:-400,speed:Array(512).fill(0),features:[],points:[0,-2,.4,3]};
  const z=E.preview(row,Array(14).fill(0));
  assert.equal(z.peak0,3);assert.equal(z.pass1,50);assert.equal(z.bars.length,48);
});

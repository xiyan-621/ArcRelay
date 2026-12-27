// Optional browser regression. Uses Playwright's library API with no device calls or online tile requests.
// Install Playwright and its Chromium in a development environment. Run: node developer/verify-ui.cjs
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const assert = require("node:assert/strict");
const {chromium} = require("playwright");
const web = path.join(__dirname,"..","location_ui","web");
const mime = {".js":"text/javascript",".html":"text/html; charset=utf-8",".css":"text/css",".svg":"image/svg+xml",".png":"image/png"};
const server = http.createServer((req,res)=>{
  const url = new URL(req.url,"http://127.0.0.1");
  const file = path.resolve(web, "." + (url.pathname === "/" ? "/index.html" : decodeURIComponent(url.pathname)));
  if (!file.startsWith(web+path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {res.writeHead(404);res.end();return;}
  res.setHeader("Content-Type", mime[path.extname(file)] || "application/octet-stream");
  res.end(fs.readFileSync(file));
});
function mockDevice() {
  const connection={ok:true,phone:"test",phoneLabel:"离线测试设备",message:"测试模式"};
  const saved=new Map();
  const list=()=>[...saved.values()].map(r=>({...r,count:r.points.length,points:undefined}));
  window.sent=[];
  window.job=null;
  window.pywebview={api:{
    refresh:async()=>connection,status:async()=>connection,
    apply:async(...args)=>{sent.push(args);return connection;},
    route_presets:async()=>({ok:true,presets:list()}),
    route_save:async(id,name,points,interval,distanceMeters,venueId)=>{
      id ||= "saved-"+saved.size;
      saved.set(id,{id,name,points,interval,distanceMeters,venueId});
      return {ok:true,id,presets:list()};
    },
    route_load:async id=>({ok:true,route:structuredClone(saved.get(id))}),
    route_start:async(points,interval,venueId)=>{
      window.sent.push({points,interval,venueId});
      window.job={id:"j1",sent:1,phase:"running",total:points.length,message:"播放中"};
      return {ok:true,playback:job};
    },
    route_stop:async()=>window.job={...job,phase:"stopped",message:"已停止"},
    route_status:async()=>window.job
  }};
}
const sufe="sufe-wudong", zju="zju-zjg-west", east="zju-zjg-east";
async function verify(browser,url) {
  const page=await browser.newPage({viewport:{width:1250,height:820}});
  page.setDefaultTimeout(6500);
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  await page.route("https://**/*",r=>r.abort());
  await page.addInitScript(mockDevice);
  await page.goto(url);
  const el=id=>page.locator("#"+id);
  const click=id=>el(id).click();
  const campus=id=>page.locator('[data-venue="'+id+'"]');
  const state=()=>page.evaluate(()=>({id:trackLayer.current().id,underlay:document.querySelector("[data-basemap][aria-pressed=true]").dataset.basemap,
    zoom:map.getZoom(),p:chosenPoint,shown:trackLayer.visible(),lat:map.getCenter().lat,lon:map.getCenter().lng,
    fits:[...catalog.values()].filter(v=>v.id===trackLayer.current().id ||
      (v.campus && v.campus===trackLayer.current().campus)).every(v=>map.getBounds().contains(L.latLngBounds(v.geometry.outer.contour))),
    fieldNames: Array.from(document.querySelectorAll(".field-name")).map(el=>el.textContent).sort(),
    labels:(()=>{let count=0;map.eachLayer(l=>{if(l instanceof L.Tooltip && l.options.className.includes("track-label")) count++;});return count;})(),
    overflow:document.querySelector("aside").scrollWidth-document.querySelector("aside").clientWidth}));
  const count=async()=>Number(await el("route-total").textContent());
  const distance=async()=>Number((await el("route-distance-value").textContent()).replaceAll(",",""));
  const mapClick=async(s,offset)=>{
    const [x,y]=await page.evaluate(([s,d])=>{
      const c=trackLayer.current().course;
      const point=map.latLngToContainerPoint(c.toWgs84(c.point(s,d)));
      const rect=map.getContainer().getBoundingClientRect();
      return [rect.left+point.x,rect.top+point.y];
    },[s,offset]);
    await page.mouse.click(x,y);
  };
  const openRun=async()=>{
    if (!await el("run-panel").evaluate(d=>d.open)) await page.locator("#run-panel > summary").click();
  };
  const generate=async(kind,seed="20261224")=>{
    await openRun();
    await el("run-strategy").selectOption(kind);
    await el("run-seed").evaluate((e,s)=>{e.value=s;},seed);
    await click("run-generate");
    assert.equal(await el("run-panel").evaluate(p=>p.open),false,await el("run-notice").textContent());
    assert.ok(await count()>0);
  };
  const expectVenue=async(id,expectedCount,expectedDistance)=>{
    const view=await state();
    assert.equal(view.id,id);assert.equal(view.labels,id===sufe?2:4);assert.ok(view.fits);
    assert.equal(await count(),expectedCount);assert.equal(await distance(),expectedDistance);
    const legible=await page.locator(".route-map-number").evaluateAll(list=>{
      const b=list.map(e=>e.getBoundingClientRect());
      return b.length>0 && b.every((a,i)=>b.slice(i+1).every(o=>
        a.left>=o.right || a.right<=o.left || a.top>=o.bottom || a.bottom<=o.top));
    });
    assert.ok(legible,"number markers overlap");
    const records=await page.locator(".route-point-select").evaluateAll(list=>list.map(b=>b.title));
    assert.ok(records.length>0);
    for(const record of records) {
      const [lat,lon]=record.match(/\d+\.\d{7}/g).map(Number);
      const [la,lo]=id===zju?[30.3073966,120.0770467]:id===east?[30.3076103,120.0784606]:[31.3059975,121.49325];
      assert.ok(Math.abs(lat-la)<.0011 && Math.abs(lon-lo)<.00069,record);
    }
  };
  const initial=await state();
  assert.equal(initial.id,sufe); assert.ok(initial.fits && initial.shown); assert.equal(initial.p,null);
  assert.equal(await el("map-view-select").locator("option").count(),3);
  assert.ok(await el("map-alert").isVisible());
  await mapClick(60,4);
  assert.ok((await state()).p);
  await campus(zju).click();assert.equal((await state()).p,null);assert.ok(await el("apply").isDisabled());
  const a=await state();
  await page.locator('[data-basemap="satellite"]').click();
  assert.deepEqual(await state(),{...a,underlay:"satellite"});
  await click("track-toggle");assert.equal((await state()).labels,0);
  await page.waitForFunction(()=>!document.querySelector(".track-label"));
  await click("track-toggle");assert.equal((await state()).labels,4);
  assert.deepEqual((await state()).fieldNames,["东田径场","西田径场 · 当前"].sort());
  await page.reload();
  assert.equal((await state()).id,zju);
  await click("route-tab");
  await generate("observation");
  await expectVenue(zju,185,1286.7);
  await el("route-name").fill("西场样本");await click("route-save");
  assert.equal(await el("route-presets").locator("option").count(),2);
  await campus(east).click();
  assert.deepEqual((await state()).fieldNames,["东田径场 · 当前","西田径场"].sort());
  assert.equal(await count(),0);
  assert.equal(await el("route-presets").locator("option").count(),1);
  await generate("normal");await expectVenue(east,214,1286.7);
  await el("route-name").fill("东场样本");await click("route-save");
  await generate("observation");await expectVenue(east,185,1286.7);
  await campus(zju).click();await expectVenue(zju,185,1286.7);
  await campus(east).click();await expectVenue(east,185,1286.7);
  await openRun();await click("run-start");await mapClick(125,3);
  assert.match(await el("run-points").textContent(),/参考里程 12\d\.\d/);
  await campus(sufe).click();assert.equal(await count(),0);
  assert.equal(await el("route-presets").locator("option").count(),1);
  await generate("normal");
  await expectVenue(sufe,215,1294.9);
  await el("route-name").fill("未保存草稿");
  await campus(zju).click();
  await expectVenue(zju,185,1286.7);
  await click("route-new");assert.equal(await count(),0);
  await el("route-presets").selectOption("saved-0");
  await expectVenue(zju,185,1286.7);
  await campus(sufe).click();
  assert.equal(await el("route-name").inputValue(),"未保存草稿");
  await expectVenue(sufe,215,1294.9);
  assert.deepEqual(await page.evaluate(()=>window.sent),[]);
  await click("route-start");assert.ok(await campus(zju).isDisabled());assert.ok(await campus(east).isDisabled());
  assert.ok(await el("map-view-select").isDisabled());
  const sent=await page.evaluate(()=>window.sent[0]);
  assert.equal(sent.venueId,sufe);assert.equal(sent.points.length,215);
  assert.ok(sent.points.every(p=>Math.abs(Number(p.lat)-31.306)<.002));
  await click("route-stop");
  await campus(zju).click();
  await openRun();await click("run-start");await mapClick(120,4);
  assert.match(await el("run-points").textContent(),/参考里程 1[12]\d\.\d/);
  const start=await el("run-points").textContent();
  await campus(sufe).click();
  assert.notEqual(await el("run-points").textContent(),start);
  await campus(zju).click();assert.equal(await el("run-points").textContent(),start);
  await click("run-finish");await mapClick(280,3.5);
  assert.equal(await el("run-close-lap").isChecked(),false);
  await el("run-laps").fill("0");await generate("normal","17");
  assert.ok(await distance()>145 && await distance()<210);
  await click("single-tab");
  await page.locator(".map-view-presets summary").click();
  await click("track-toggle");
  await page.evaluate(()=>{map.setView([30.3071,120.07735],19,{animate:false});});
  await el("map-view-name").fill("局部");await click("map-view-save");
  await page.reload();
  const view=await state();assert.equal(view.id,zju);assert.equal(view.shown,false);
  assert.equal(view.zoom,19);assert.ok(Math.abs(view.lat-30.3071)<.00001);
  await page.locator(".map-view-presets summary").click();
  page.once("dialog",d=>d.accept());await click("map-view-delete");
  assert.equal(await el("map-view-select").locator("option").count(),3);
  assert.ok(await el("map-view-delete").isDisabled());
  await page.evaluate(()=>{localStorage.removeItem("location-desk.map-views.v2");localStorage.setItem("location-desk.map-views.v1",JSON.stringify({version:1,selected:"legacy",presets:[{id:"legacy",name:"旧版",lat:31.305,lon:121.493,zoom:18,track:false}]}))});
  await page.reload();assert.equal(await el("map-view-select").inputValue(),"legacy");
  await page.evaluate(()=>localStorage.setItem("location-desk.map-views.v2","broken"));
  await page.reload();assert.equal((await state()).id,sufe);
  assert.match(await el("map-view-status").textContent(),/无法读取/);
  await page.setViewportSize({width:810,height:650});
  await campus(zju).click(); const compact=await state();
  assert.equal(compact.overflow,0);assert.ok(compact.fits);
  await campus(east).click();
  const paired=await state();
  assert.ok(paired.fits && paired.labels===4 && paired.fieldNames.length===2);
  await page.reload();assert.equal((await state()).id,east);
  // The two input libraries are independent of the saved point list.
  const ends=el("run-endpoints"), plans=el("run-training");
  const saveInput=async(root,name)=>{
    await root.locator('[data-action="save"]').click();
    await root.locator("input").fill(name);
    await root.locator('[data-action="confirm"]').click();
    assert.equal(await root.locator("select").inputValue(),name);
  };
  await click("route-tab"); await openRun();
  await click("run-start"); await mapClick(72,2.4);
  await click("run-finish"); await mapClick(287,5.3);
  const picked=await el("run-points").textContent();
  assert.equal(await el("run-close-lap").isChecked(),false);
  await saveInput(ends,"两端");
  await el("run-close-lap").check();
  assert.equal(await ends.locator("select").inputValue(),"");
  await saveInput(ends,"整圈");
  await el("run-laps").fill("4"); await el("run-pace").fill("5:70");
  await plans.locator('[data-action="save"]').click();
  assert.match(await plans.locator('[role="status"]').textContent(),/配速/);
  await el("run-pace").fill("6：08");
  await saveInput(plans,"轻松跑");
  await el("run-laps").fill("6");
  page.once("dialog",d=>d.accept());
  await saveInput(plans,"轻松跑");
  assert.equal(await plans.locator("option").count(),2);
  await campus(sufe).click();
  assert.equal(await ends.locator("option").count(),1);
  await plans.locator("select").selectOption("轻松跑");
  assert.equal(await el("run-laps").inputValue(),"6");
  assert.equal(await el("run-pace").inputValue(),"6:08");
  await campus(east).click();
  await page.reload(); await click("route-tab"); await openRun();
  await el("run-interval").fill("4");
  await el("run-strategy").selectOption("observation");
  await ends.locator("select").selectOption("整圈");
  assert.ok(await el("run-close-lap").isChecked());
  await ends.locator("select").selectOption("两端");
  assert.equal(await el("run-points").textContent(),picked);
  assert.equal(await el("run-close-lap").isChecked(),false);
  await plans.locator("select").selectOption("轻松跑");
  assert.equal(await el("run-laps").inputValue(),"6");
  assert.equal(await el("run-pace").inputValue(),"6:08");
  assert.equal(await el("run-interval").inputValue(),"4");
  assert.equal(await el("run-strategy").inputValue(),"observation");
  assert.equal((await state()).overflow,0);
  assert.equal(await count(),0);
  assert.deepEqual(await page.evaluate(()=>window.sent),[]);
  if(process.env.LOCATIONDESK_PRESET_SHOT) {
    await page.locator(".run-presets").scrollIntoViewIfNeeded();
    await page.locator(".run-presets").screenshot({path:process.env.LOCATIONDESK_PRESET_SHOT});
  }
  await generate("normal","17");
  assert.ok(await distance()>2590 && await distance()<2950);
  await openRun();
  for(const root of [ends,plans]){
    page.once("dialog",d=>d.accept());
    await root.locator('[data-action="delete"]').click();
  }
  await page.reload(); await click("route-tab"); await openRun();
  // Named presets may be deleted independently of the last successful simulation.
  assert.equal(await el("run-points").textContent(),picked);
  assert.equal(await el("run-close-lap").isChecked(),false);
  assert.equal(await el("run-laps").inputValue(),"6");
  assert.equal(await el("run-pace").inputValue(),"6:08");
  assert.equal(await count(),0);
  assert.deepEqual(await page.evaluate(()=>window.sent),[]);
  await el("run-laps").fill("11"); await el("run-pace").fill("7:78"); await click("run-generate");
  await page.reload(); await click("route-tab"); await openRun();
  assert.equal(await el("run-laps").inputValue(),"6");
  assert.equal(await el("run-pace").inputValue(),"6:08");
  await campus(zju).click();
  assert.notEqual(await el("run-points").textContent(),picked);
  assert.equal(await el("run-laps").inputValue(),"6");
  assert.equal(await el("run-pace").inputValue(),"6:08");
  await campus(east).click();
  assert.equal(await el("run-points").textContent(),picked);
  assert.equal(await ends.locator("option").count(),2);
  assert.equal(await plans.locator("option").count(),1);
  await page.evaluate(()=>localStorage.setItem("location-desk.run-presets.v1.training","broken"));
  await page.reload(); await click("route-tab"); await openRun();
  assert.ok(await plans.locator('[data-action="save"]').isDisabled());
  // Named presets may be deleted independently of the last successful simulation.
  assert.equal(await el("run-points").textContent(),picked);
  assert.equal(await el("run-close-lap").isChecked(),false);
  assert.equal(await el("run-laps").inputValue(),"6");
  assert.equal(await el("run-pace").inputValue(),"6:08");
  assert.equal(await count(),0);
  assert.deepEqual(await page.evaluate(()=>window.sent),[]);
  await el("run-laps").fill("11"); await el("run-pace").fill("7:78"); await click("run-generate");
  await page.reload(); await click("route-tab"); await openRun();
  assert.equal(await el("run-laps").inputValue(),"6");
  assert.equal(await el("run-pace").inputValue(),"6:08");
  await campus(zju).click();
  assert.notEqual(await el("run-points").textContent(),picked);
  assert.equal(await el("run-laps").inputValue(),"6");
  assert.equal(await el("run-pace").inputValue(),"6:08");
  await campus(east).click();
  assert.equal(await el("run-points").textContent(),picked);
  assert.equal(await ends.locator("option").count(),2);
  await generate("normal","17");
  await page.evaluate(()=>localStorage.setItem("location-desk.last-run.v1","broken"));
  await page.reload(); await click("route-tab"); await openRun();
  assert.equal(await el("run-laps").inputValue(),"3");
  assert.equal(await el("run-pace").inputValue(),"5:30");
  assert.equal(await el("run-close-lap").isChecked(),true);
  console.log("PASS: last successful generation, manual edits, bad input and safe storage fallback.");
  console.log("PASS: input presets, editing, scope, reload, combination, deletion, corrupt storage and generation.");
  assert.deepEqual(errors,[]);
  console.log("PASS: map, basemaps, offline, projections, both strategies, per-venue drafts, saved routes, mock playback, endpoints, migration, recovery and 810x650 layout.");
}
(async()=>{
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  const browser=await chromium.launch({executablePath:process.env.LOCATIONDESK_CHROMIUM || undefined});
  try{await verify(browser,"http://127.0.0.1:"+server.address().port+"/");}
  finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>server.close());

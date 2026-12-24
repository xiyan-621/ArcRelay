// From the unzipped LocationDesk directory: node developer/verify-model.cjs
// Uses the production algorithms without loading a map, connecting to a phone or using the network.
'use strict';
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const web = path.join(__dirname, '..', 'location_ui', 'web');
const files = ['wudong-track.js', 'running-model.js', 'running-course.js', 'tracks.js', 'running-observation.js'];
const code = files.map(f => fs.readFileSync(path.join(web, f), 'utf8')).join('\n');
const {catalog, model, obs, sample} = vm.runInNewContext(code +
  '\n({catalog:createTrackCatalog(), model:RunningRouteModel, obs:RunningObservationModel, sample:sampleRunningRoute})');
const digest = obj => crypto.createHash('sha256').update(JSON.stringify(obj)).digest('hex');
assert.deepEqual([...catalog.keys()], ['sufe-wudong','zju-zjg-west','zju-zjg-east']);
const settings = {
  laps: 3, start: 0, finish: 0, direction: 1, startOffset: .4, finishOffset: .4,
  paceSeconds: 330, seed: 20261224, walkInterval: 400, walkIntervalCv: .55, walkKmh: 4,
  walkLength: 24, walkLengthCv: .25, walkTerrain: 'mixed', walkLane: 0, bendWalkLane: 0,
  speedVariation: .09, drift: .55, speedCorrelation: 35, driftCorrelation: 14,
  laneGap: 54, laneGapCv: .6, bend: 0
};
const norm = (p, q) => Math.hypot(p.x - q.x, p.y - q.y);
const closedLength = seq => seq.reduce((n,p,i)=>n+norm(p,seq[(i+1)%seq.length]),0);
function cross(a,b,c) { return (b.x-a.x)*(c.y-a.y)-(b.y-a.y)*(c.x-a.x); }
function checkEdges(a,b) {
  for (let i=0;i<a.length;i++) for (let j=0;j<b.length;j++) {
    if (a===b && (i===j || i===(j+1)%b.length || j===(i+1)%a.length)) continue;
    const p=a[i],q=a[(i+1)%a.length],u=b[j],v=b[(j+1)%b.length];
    if (Math.max(p.x,q.x)<Math.min(u.x,v.x) || Math.max(u.x,v.x)<Math.min(p.x,q.x)
        || Math.max(p.y,q.y)<Math.min(u.y,v.y) || Math.max(u.y,v.y)<Math.min(p.y,q.y)) continue;
    assert.ok(cross(p,q,u)*cross(p,q,v)>0 || cross(u,v,p)*cross(u,v,q)>0, 'contour intersects');
  }
}
function geometry(venue) {
  const {geometry:g,course:c}=venue;
  const rings=[g.inner,g.outer].map(r=>r.contour.map(ll=>c.local(...ll)));
  for (const r of rings) checkEdges(r,r);
  checkEdges(...rings);
  const names=['west','south','east','north'];
  for (const r of [g.inner,g.outer]) names.forEach((s,i)=>{
    assert.ok(norm(c.local(...r.at(s,1)),c.local(...r.at(names[(i+1)%4],0)))<1e-6,'open seam');
  });
  const dense=ring=>names.flatMap(key=>Array.from({length:2000},(_,i)=>c.local(...ring.at(key,i/2000))));
  const inner=dense(g.inner), outer=dense(g.outer);
  const width=inner.map((p,i)=>norm(p,outer[i]));
  if (venue.id==='sufe-wudong') {
    // Byte-for-byte coordinate sequence of both contours before the dual-venue refactor.
    assert.equal(digest([g.inner.contour,g.outer.contour]),'8eba66078ad98473e50ac925a267215f5a46ab78282ef2ddef2ac56e66c27c51');
    assert.ok(Math.abs(Math.min(...width)-7.996)<.002 && Math.abs(Math.max(...width)-15.049)<.002);
  } else assert.ok(width.every(w=>Math.abs(w-9.76)<1e-6));
  const reference=Array.from({length:8000},(_,i)=>c.point(i/20,0));
  let maxRoundtripM=0;
  const stations=[0,.001,84.39,199.999,200,284.39,399.999,...Array.from({length:40},(_,i)=>i*10+.7)];
  for(const s of stations) for(const d of [.15,3.9,8.8]){
    const p=c.point(s,d), r=c.project(...c.toWgs84(p));
    maxRoundtripM=Math.max(maxRoundtripM,norm(p,c.point(r.station,r.offset)));
  }
  assert.ok(maxRoundtripM<1e-4,'projection round trip');
  const mapped=closedLength(reference);
  if (venue.campus==='zju-zjg') assert.ok(Math.abs(mapped-400)<.01);
  if (venue.id==='sufe-wudong') assert.ok(Math.abs(mapped-395.35069)<.005);
  return {contoursSHA256:digest([g.inner.contour,g.outer.contour]),innerM:closedLength(inner),
    outerM:closedLength(outer),mappedReferenceM:mapped,widthM:[Math.min(...width),Math.max(...width)],
    roundTrips:stations.length*3,maxRoundtripM};
}
function checkPoints(pts,run,c) {
  assert.ok(pts.length>1 && pts[0].time===0 && pts[0].distanceMeters===0);
  assert.equal(pts.at(-1).time,run.duration);
  assert.ok(Math.abs(pts.at(-1).distanceMeters-run.distance)<1e-6);
  for(let i=0;i<pts.length;i++) {
    const p=pts[i];
    assert.ok(/^-?\d+\.\d{7}$/.test(p.lat)&&/^-?\d+\.\d{7}$/.test(p.lon));
    const {x,y}=c.local(+p.lat,+p.lon);
    assert.ok(Math.hypot(x,y)<130,'sample belongs to another venue');
    if(i) assert.ok(p.time>pts[i-1].time && p.distanceMeters>=pts[i-1].distanceMeters);
  }
}
function exercise(venue,opts,interval,repeat=false) {
  const c=venue.course;
  const run=model.simulate(opts,c);
  assert.ok(Math.abs(run.duration*1000/run.distance-opts.paceSeconds)<1e-6);
  const plain=sample(run,c,interval).points;
  const observed=obs.observe(run,c,{strength:1,spacing:28});
  const biased=obs.sample(run,observed,c,interval).points;
  for(const pts of [plain,biased]) checkPoints(pts,run,c);
  const fixes = new Map(observed.points.map(f=>[f.time,f]));
  for (const b of biased) {
    const f=fixes.get(b.time);
    assert.ok(f && norm(c.local(+b.lat,+b.lon),f)<.009,'a numbered point is not an observed fix');
  }
  assert.throws(()=>sample(run,c,0));
  assert.throws(()=>obs.sample(run,observed,c,0));
  assert.throws(()=>sample(run,c,run.duration/100001));
  assert.throws(()=>obs.sample(run,observed,c,run.duration/100001));
  const summary={distanceM:run.distance,durationS:run.duration,plainCount:plain.length,
    observedCount:biased.length,drops:observed.drops,normalSHA256:digest(plain),observationSHA256:digest(biased)};
  if(repeat) assert.deepEqual(exercise(venue,opts,interval,false),summary,'non-deterministic seed');
  return summary;
}
const report={settings,intervalSeconds:2,observation:{strength:1,spacing:28},venues:{}};
for(const [id,v] of catalog) {
  const entry=report.venues[id]={geometry:geometry(v),example:exercise(v,settings,2,true)};
  let runs=0;
  for(const direction of [1,-1]) for(const seed of [0,1,4294967295]) {
    const p={...settings,direction,seed,laps:1,start:391.2,finish:73.6,startOffset:2.3,finishOffset:5.6};
    exercise(v,p,seed===1?.8:3.5);
    runs++;
  }
  exercise(v,{...settings,laps:0,start:399.5,finish:1.3,walkInterval:0},5);
  entry.extraScenarios=runs+1;
  assert.throws(()=>model.simulate({...settings,laps:0},v.course));
}
if (process.argv.includes('--check')) {
  const ref = JSON.parse(fs.readFileSync(path.join(__dirname,'reference-results.json'),'utf8'));
  assert.deepEqual(report,ref,'model differs from the reference run; review the JSON without --check');
  console.log('PASS: three venues match the reference geometry, times, point counts and digests.');
} else {
  console.log(JSON.stringify(report,null,2));
}

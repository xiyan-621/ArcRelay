// Rebuild interoperable [longitude, latitude] lines from the exact UI geometry.
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const web = path.join(__dirname, "..", "location_ui", "web");
const source = ["wudong-track.js", "running-model.js", "running-course.js", "tracks.js"]
  .map(name=>fs.readFileSync(path.join(web,name),"utf8")).join("\n");
const venues = vm.runInNewContext(source+"\ncreateTrackCatalog()");
const features = [];
for (const [venueId, venue] of venues) for (const boundary of ["inner","outer"]) {
  const ring = venue.geometry[boundary];
  const coordinates = ring.contour.map(([lat,lon])=>[lon,lat]);
  coordinates.push(coordinates[0]);
  features.push({type:"Feature",id:venueId+"-"+boundary,properties:{
    venueId, name:venue.title, boundary, label:boundary==="inner"?"最内圈":"最外圈",
    "stroke":boundary==="inner"?"#006b67":"#98400e","stroke-width":2.4,
    estimatedSections:venue.estimated[boundary].map(([section,a,b])=>[section,a,b].join(":")).join(","),
    note:venue.note
  },geometry:{type:"LineString",coordinates}});
}
const result=JSON.stringify({type:"FeatureCollection",features},null,2)+"\n";
const output=path.join(__dirname,"tracks.geojson");
if(process.argv.includes("--check")){
  if(fs.readFileSync(output,"utf8")!==result) throw new Error("Rebuild tracks.geojson from the current UI.");
  console.log("PASS: source and GeoJSON match.");
}else{
  fs.writeFileSync(output,result);
  console.log("Wrote "+features.length+" closed LineStrings.");
}

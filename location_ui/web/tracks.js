"use strict";

// A positive angle tilts the southbound long axis toward the east.
// Keep the fit independent of the zoom level and of the Web Mercator pixel size.
function createStandardTrackGeometry({origin, southEastDegrees, straight, innerRadius, width}) {
  const {toWgs84} = createLocalFrame(origin);
  const angle = southEastDegrees * Math.PI / 180;
  const sin = Math.sin(angle), cos = Math.cos(angle), half = straight / 2;
  const point = (s, d) => toWgs84({x: sin * s + cos * d, y: -cos * s + sin * d});
  function ring(r) {
    function at(name, t) {
      if (name === "west") return point(-half + straight * t, -r);
      if (name === "east") return point(half - straight * t, r);
      if (name === "north") return point(-half - r * Math.sin(Math.PI * t), r * Math.cos(Math.PI * t));
      if (name === "south") return point(half + r * Math.sin(Math.PI * t), -r * Math.cos(Math.PI * t));
      throw new RangeError("未知跑道分段");
    }
    const sections = {};
    for (const name of ["north", "west", "south", "east"]) {
      const n = name === "north" || name === "south" ? 144 : 72;
      sections[name] = Array.from({length: n + 1}, (_, i) => at(name, i / n));
    }
    return {at, sections, contour: Object.values(sections).flatMap(points => points.slice(0, -1))};
  }
  return {origin, inner: ring(innerRadius), outer: ring(innerRadius + width)};
}

function createTrackCatalog() {
  // A venue owns its contour, projection and uncertainty intervals. Every interval is
  // [section, start fraction, end fraction], in the direction of increasing station.
  const specs = [
    {
      id: "sufe-wudong", short: "上财武东", title: "上海财经大学武东田径场",
      preset: "一号预设", city: "上海", geometry: createWudongTrackGeometry(),
      estimated: {
        inner: [["north", .03, .10], ["north", .87, .96], ["south", .39, .63], ["south", .80, .92]],
        outer: [["north", 0, .12], ["south", .33, .67], ["south", .78, 1], ["east", 0, .075], ["east", .94, 1]]
      },
      note: "按当前卫星底图的蓝色跑道边缘重绘。树冠遮挡和铺装交接处为虚线估算段。",
      links: [["学校场馆", "https://sports.sufe.edu.cn/63/a8/c1930a222120/page.htm"],
              ["高德地点", "https://www.amap.com/place/B00156EMTQ"]]
    },
    {
      id: "zju-zjg-west", short: "浙大紫金港西", title: "浙江大学紫金港西田径场",
      preset: "二号预设", city: "杭州", campus: "zju-zjg", side: "west", fieldName: "西田径场",
      // 64 image transects for the pose, 64 held out. Dimensions are model
      // constraints, not survey measurements. See the accompanying calibration data.
      geometry: createStandardTrackGeometry({
        origin: {lat: 30.3073966001, lon: 120.0770466987}, southEastDegrees: 9.79624264,
        straight: 84.39, innerRadius: 36.5, width: 8 * 1.22
      }),
      estimated: {inner: [["south", .22, .72]], outer: [["south", .16, .82], ["east", .28, .69]]},
      note: "西场为人工草坪。内沿按影像配准，外沿按 8 道估算。南弯及东侧遮挡区用虚线标出。",
      links: [["学校场馆", "https://tyys.zju.edu.cn/redir.php?catalog_id=172636"],
              ["西田径场底图", "https://www.openstreetmap.org/way/161322822"]]
    },
    {
      id: "zju-zjg-east", short: "浙大紫金港东", title: "浙江大学紫金港东田径场",
      preset: "三号预设", city: "杭州", campus: "zju-zjg", side: "east", fieldName: "东田径场",
      // Independent fit to the eastern field. 118 usable profiles, split 59/59.
      geometry: createStandardTrackGeometry({
        origin: {lat: 30.3076102722, lon: 120.0784606223}, southEastDegrees: 9.32117753,
        straight: 84.39, innerRadius: 36.5, width: 8 * 1.22
      }),
      estimated: {inner: [["south", .25, .89], ["east", .07, .22]],
                  outer: [["south", .20, .94], ["north", .58, .84], ["east", .08, .24]]},
      note: "东场为天然草坪。内沿按影像配准，外沿按 8 道估算。南弯等遮挡区用虚线标出。",
      links: [["学校场馆", "https://tyys.zju.edu.cn/redir.php?catalog_id=172636"],
              ["东田径场底图", "https://www.openstreetmap.org/relation/14296233"]]
    }
  ];
  return new Map(specs.map(spec => [spec.id, {...spec, course: createRunningCourse(spec.geometry)}]));
}

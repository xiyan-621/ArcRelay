"use strict";

function mountRunningSimulator(map, overlay, routeEditor) {
  const field = name => document.getElementById(`run-${name}`);
  const panel = field("panel");
  const form = field("form");
  const startButton = field("start");
  const finishButton = field("finish");
  const closeLap = field("close-lap");
  const markers = L.layerGroup();
  const initial = {station: 0, offset: RunningRouteModel.DEFAULT_OFFSET};
  let start = initial;
  let finish = initial;
  let picking = "";
  const strategy = field("strategy");
  let venue = overlay.current();
  let course = venue.course;
  const session = new Map();
  const inputs = [...form.querySelectorAll("input, select")];
  function switchVenue(id) {
    if (id === venue.id) return;
    session.set(venue.id, {
      start, finish, fields: inputs.map(input => input.type === "checkbox" ? input.checked : input.value)
    });
    setPicking("");
    markers.clearLayers();
    venue = overlay.current();
    course = venue.course;
    const draft = session.get(id);
    start = draft?.start ?? initial;
    finish = draft?.finish ?? initial;
    form.reset();
    if (draft) inputs.forEach((input, i) => {
      if (input.type === "checkbox") input.checked = draft.fields[i];
      else input.value = draft.fields[i];
    });
    syncStrategy();
    endpoints.refresh();
    training.refresh();
    notice("");
    updateEndpoints();
  }
  function syncStrategy() {
    field("observation-settings").hidden = strategy.value !== "observation";
  }

  function notice(text, kind = "") {
    field("notice").textContent = text;
    field("notice").dataset.kind = kind;
  }

  function markEndpoints() {
    markers.clearLayers();
    if (!panel.open || !routeEditor.canGenerate()) return;
    markers.addTo(map);
    const endpoints = [[start, closeLap.checked ? "起终点" : "起点", "#19706b"]];
    if (!closeLap.checked) endpoints.push([finish, "终点", "#9b4b19"]);
    for (const [point, text, color] of endpoints) {
      const location = course.toWgs84(course.point(point.station, point.offset));
      L.circleMarker(location, {radius: 5, weight: 2, color: "white", interactive: false,
        fillColor: color, fillOpacity: 1, pane: "markerPane"})
        .bindTooltip(text, {permanent: true, direction: "top", offset: [0, -4], interactive: false})
        .addTo(markers);
    }
  }

  function updateEndpoints() {
    const at = value => `参考里程 ${value.station.toFixed(1)} 米处`;
    field("points").textContent = `起点 ${at(start)} · ${closeLap.checked ? "终点同起点" : `终点 ${at(finish)}`}`;
    markEndpoints();
    endpoints.sync();
  }

  function setPicking(which) {
    picking = which;
    startButton.setAttribute("aria-pressed", String(which === "start"));
    finishButton.setAttribute("aria-pressed", String(which === "finish"));
    if (which) {
      overlay.show();
      routeEditor.finishPicking();
      notice(`请在内外圈之间点击${which === "start" ? "起点" : "终点"}。`);
    }
  }

  function number(name, label, {integer = false, positive = false} = {}) {
    const element = field(name);
    const value = element.valueAsNumber;
    if (!Number.isFinite(value) || (positive && value <= 0) || (integer && !Number.isInteger(value))
        || (element.min && value < Number(element.min)) || (element.max && value > Number(element.max))) {
      throw new Error(`${label}输入无效，请检查数值。`);
    }
    return value;
  }

  function trainingValues() {
    const pace = /^([0-9]{1,2})[:：]([0-5][0-9])$/.exec(field("pace").value.trim());
    const paceSeconds = pace ? Number(pace[1]) * 60 + Number(pace[2]) : 0;
    if (paceSeconds < 60 || paceSeconds > 3600) throw new Error("请按 5:30 的格式输入全程配速，范围为 1:00 到 60:00 / 公里。");
    return {laps: number("laps", "完整圈数", {integer: true}), paceSeconds};
  }

  const formatPace = seconds => Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
  const {LAP, MIN_OFFSET, MAX_OFFSET} = RunningRouteModel;
  const validPoint = p => Number.isFinite(p?.station) && p.station >= 0 && p.station < LAP
    && Number.isFinite(p.offset) && p.offset >= MIN_OFFSET && p.offset <= MAX_OFFSET;
  const coords = ({station, offset}) => ({station, offset});
  const endpoints = mountRunPresets({
    root: field("endpoints"), label: "起终点", scope: "当前场地", key: () => "endpoints." + venue.id,
    capture: () => ({start: coords(start), finish: coords(closeLap.checked ? start : finish), closed: closeLap.checked}),
    valid: v => validPoint(v?.start) && validPoint(v.finish) && typeof v.closed === "boolean",
    describe: v => v.start.station.toFixed(1) + " m → " + (v.closed ? "同起点" : v.finish.station.toFixed(1) + " m"),
    apply(v) {
      if (!routeEditor.canGenerate()) throw new Error("请先停止顺序定位再切换起终点。");
      setPicking("");
      routeEditor.finishPicking();
      start = v.start;
      finish = v.finish;
      closeLap.checked = v.closed;
      overlay.show();
      updateEndpoints();
      notice("");
    }
  });
  const training = mountRunPresets({
    root: field("training"), label: "圈数与配速", scope: "全部场地", key: () => "training",
    capture: trainingValues,
    valid: v => Number.isInteger(v?.laps) && v.laps >= 0 && v.laps <= 100
      && Number.isInteger(v.paceSeconds) && v.paceSeconds >= 60 && v.paceSeconds <= 3600,
    describe: v => v.laps + " 圈 · " + formatPace(v.paceSeconds) + "/km",
    apply(v) {
      field("laps").value = v.laps;
      field("pace").value = formatPace(v.paceSeconds);
      notice("");
    }
  });
  for (const name of ["pace", "laps"]) field(name).addEventListener("input", training.sync);

  function parameters() {
    const {laps, paceSeconds} = trainingValues();
    const seedField = field("seed");
    const seed = !seedField.value && !seedField.validity.badInput
      ? crypto.getRandomValues(new Uint32Array(1))[0] : number("seed", "随机种子", {integer: true});
    const walkInterval = number("walk-interval", "平均恢复间隔");
    const endpoint = closeLap.checked ? start : finish;
    return {
      paceSeconds, seed, walkInterval,
      laps, direction: Number(field("direction").value),
      start: start.station, startOffset: start.offset, finish: endpoint.station, finishOffset: endpoint.offset,
      walkIntervalCv: walkInterval ? number("walk-cv", "恢复间隔变异系数") : 0,
      walkKmh: walkInterval ? number("walk-speed", "步行时速") : 4,
      walkLength: walkInterval ? number("walk-length", "平均步行距离") : 24,
      walkLengthCv: walkInterval ? number("walk-length-cv", "步行距离变异系数") : 0,
      walkTerrain: field("terrain").value, walkLane: Number(field("walk-lane").value),
      bendWalkLane: Number(field("bend-walk-lane").value),
      speedVariation: number("speed-variation", "速度波动") / 100, drift: number("drift", "偏线标准差"),
      speedCorrelation: number("speed-correlation", "速度相关距离"), driftCorrelation: number("drift-correlation", "偏线相关距离"),
      laneGap: number("lane-gap", "平均留道距离"), laneGapCv: number("lane-cv", "留道变异系数"), bend: Number(field("bend").value)
    };
  }

  for (const [button, which] of [[startButton, "start"], [finishButton, "finish"]]) {
    button.addEventListener("click", () => {
      if (!routeEditor.canGenerate()) { notice("请先停止顺序定位再选点。", "error"); return; }
      setPicking(picking === which ? "" : which);
      if (!picking) notice("");
    });
  }
  closeLap.addEventListener("change", updateEndpoints);
  strategy.addEventListener("change", () => { syncStrategy(); notice(""); });
  syncStrategy();
  document.getElementById("route-add").addEventListener("click", () => setPicking(""));
  document.getElementById("single-tab").addEventListener("click", () => {
    setPicking("");
    markers.clearLayers();
  });
  document.getElementById("route-tab").addEventListener("click", markEndpoints);
  panel.addEventListener("toggle", () => {
    if (panel.open && routeEditor.canGenerate()) overlay.show();
    if (!panel.open) setPicking("");
    markEndpoints();
  });
  form.addEventListener("submit", event => {
    event.preventDefault();
    if (!routeEditor.canGenerate()) { notice("请先停止顺序定位再生成。", "error"); return; }
    try {
      const settings = parameters();
      const run = RunningRouteModel.simulate(settings, course);
      const interval = number("interval", "采样间隔", {positive: true});
      let sampled;
      let observationSummary = "";
      if (strategy.value === "observation") {
        const strength = number("bias-strength", "恢复偏移幅度") / 100;
        const spacing = number("bias-spacing", "常规中断间距");
        const observed = RunningObservationModel.observe(run, course, {strength, spacing});
        sampled = RunningObservationModel.sample(run, observed, course, interval);
        observationSummary = ` · 中断 ${observed.drops} 次 · 最大偏差 ${observed.peakError.toFixed(1)} 米`;
      } else {
        sampled = sampleRunningRoute(run, course, interval);
      }
      const message = `已生成 ${sampled.points.length} 个点 · ${run.distance.toFixed(1)} 米 · ${run.duration.toFixed(1)} 秒 · 全程 ${formatPace(settings.paceSeconds)}/km · 种子 ${settings.seed}${observationSummary}。`;
      if (routeEditor.useGenerated({...sampled, interval, message, distanceMeters: run.distance})) {
        setPicking("");
        panel.open = false;
        notice("");
        overlay.show();
      }
    } catch (error) {
      notice(error.message || "无法生成跑步路线。", "error");
    }
  });

  return {
    switchVenue,
    selectEndpoint(latlng) {
      if (!picking || !panel.open || !routeEditor.canGenerate()) return false;
      const point = course.project(latlng.lat, latlng.lng);
      if (point.distance > 1.25) {
        notice("请点击地图上内外圈之间的跑道。", "error");
        return true;
      }
      if (picking === "start") start = point;
      else { finish = point; closeLap.checked = false; }
      setPicking("");
      updateEndpoints();
      notice("");
      return true;
    }
  };
}

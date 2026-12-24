"use strict";

const fields = Object.fromEntries([
  "device", "device-text", "refresh", "point-title", "point-detail", "latitude",
  "longitude", "resolution", "apply", "restore", "feedback", "feedback-text",
  "current", "current-position", "search-form", "query", "search-button",
  "search-results", "real-current",
  "real-location-source", "real-location-position", "real-location-accuracy", "virtual-map-accuracy"
].map(id => [id, document.getElementById(id)]));

const catalog = createTrackCatalog();
const defaultVenue = catalog.values().next().value;
const map = L.map("map", {zoomControl: false, attributionControl: false, maxZoom: 22,
  zoomSnap: .25, worldCopyJump: true, fadeAnimation: false})
  .setView([defaultVenue.geometry.origin.lat, defaultVenue.geometry.origin.lon], 18);
L.control.attribution({prefix: false}).addTo(map);
L.control.zoom({position: "bottomright"}).addTo(map);
const trackLayer = mountTrackLayers(map, catalog);
trackLayer.activate(defaultVenue.id);

const pinIcon = L.divIcon({
  html: '<div class="pin" aria-hidden="true"></div>',
  className: "map-pin",
  iconSize: [28, 34],
  iconAnchor: [14, 33.8]
});
let chosenPoint = null;
let marker;
let selectedDot;
let appliedDot;
let virtualRing;
let realDot;
let accuracyRing;
let locationRequest = 0;
let bridge;
let busy = false;
let state = {};
let deviceCommand = 0;
let statusPending = false;
let routeWasActive = false;

let mapViews;
const routeEditor = mountRouteEditor(map, {
  initialVenue: defaultVenue.id,
  fitRoute: trackLayer.fitRoute,
  onVenueLock: locked => mapViews?.setLocked(locked || busy),
  onResumeVenue: id => { if (catalog.has(id)) mapViews.choose(id, false); },
  onControlsChanged: () => {
    const active = routeEditor.isActive();
    if (routeWasActive && !active) readDeviceStatus();
    routeWasActive = active;
    updateControls();
  },
  restoreLocation: () => perform("restore", "正在恢复真实定位…")
});
const runningSimulator = mountRunningSimulator(map, trackLayer, routeEditor);
function changeVenue(id) {
  if (!catalog.has(id) || !routeEditor.canSwitchVenue() || busy) return false;
  fields["search-results"].hidden = true;
  if (trackLayer.current().id === id) return true;
  locationRequest++;
  marker?.remove();
  selectedDot?.remove();
  marker = selectedDot = chosenPoint = null;
  fields.latitude.textContent = fields.longitude.textContent = "—";
  fields["point-title"].textContent = "在地图上选点";
  fields["point-detail"].textContent = "放大地图后，点击想要的位置。";
  trackLayer.activate(id);
  routeEditor.switchVenue(id);
  runningSimulator.switchVenue(id);
  updateControls();
  return true;
}
mapViews = mountMapViewPresets(map, catalog, trackLayer, changeVenue);
mountBasemaps(map);
mountRuler(map);

function decimal(value) {
  const rounded = Number(value).toFixed(7);
  return rounded === "-0.0000000" ? "0.0000000" : rounded;
}

function metresPerPixel(lat) {
  return 2 * Math.PI * 6378137 * Math.cos(lat * Math.PI / 180)
    / (256 * 2 ** map.getZoom());
}

function calculateResolution() {
  const lat = Number(chosenPoint?.lat ?? map.getCenter().lat);
  const metres = metresPerPixel(lat);
  const overscaled = map.getZoom() > 19 ? " · 底图放大" : "";
  fields.resolution.textContent = `约 ${metres.toFixed(2)} 米/屏幕像素${overscaled}`;
}

function showPoint(lat, lon, title, description, {centre = false, mapRadius = null} = {}) {
  const coordinate = L.latLng(Number(lat), Number(lon)).wrap();
  const point = {lat: decimal(coordinate.lat), lon: decimal(coordinate.lng), mapRadius};
  chosenPoint = point;
  const location = [Number(point.lat), Number(point.lon)];
  if (!marker) {
    marker = L.marker(location, {icon: pinIcon, interactive: false, keyboard: false}).addTo(map);
    selectedDot = L.circleMarker(location, {
      radius: 3, color: "#075e57", weight: 1, fillColor: "#fff", fillOpacity: 1,
      pane: "markerPane", interactive: false
    }).addTo(map);
  } else {
    marker.setLatLng(location);
    selectedDot.setLatLng(location);
  }
  if (centre) map.setView(location, Math.max(map.getZoom(), 18));
  fields["point-title"].textContent = title;
  fields["point-detail"].textContent = description;
  fields.latitude.textContent = point.lat;
  fields.longitude.textContent = point.lon;
  calculateResolution();
  updateControls();
}

function updateControls() {
  const routeActive = routeEditor.isActive();
  fields.refresh.disabled = !bridge || busy || routeActive;
  fields.apply.disabled = !bridge || !chosenPoint || !state.phone || busy || routeActive;
  fields.restore.disabled = !bridge || (!state.phone && !state.canClear) || busy || routeEditor.isStarting();
  mapViews?.setLocked(busy || !routeEditor.canSwitchVenue());
  routeEditor.setDevice({phone: state.phone, canClear: state.canClear, busy});
}

function feedback(message, kind = "") {
  fields["feedback-text"].textContent = message;
  fields.feedback.className = ["feedback", kind].filter(Boolean).join(" ");
}

function hideRealLocation() {
  realDot?.remove();
  accuracyRing?.remove();
  realDot = null;
  accuracyRing = null;
  fields["real-current"].hidden = true;
}

function showRealLocation(fix) {
  const {lat, lon, accuracy, source} = fix;
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return false;
  hideRealLocation();
  const point = [lat, lon];
  realDot = L.circleMarker(point, {
    radius: 7, color: "#fff", weight: 2, fillColor: "#2169bb",
    fillOpacity: 1, interactive: false, pane: "markerPane"
  }).addTo(map);
  const measuredAccuracy = Number.isFinite(accuracy) && accuracy > 0;
  fields["real-location-source"].textContent = source;
  fields["real-location-position"].textContent = `${decimal(lat)}, ${decimal(lon)}`;
  fields["real-location-accuracy"].textContent = measuredAccuracy ? `精度半径约 ${Math.round(accuracy)} 米` : "";
  fields["real-current"].hidden = false;
  if (measuredAccuracy) {
    accuracyRing = L.circle(point, {
      radius: accuracy, color: "#3e87d4", fillColor: "#5390dc",
      fillOpacity: .13, weight: 1, interactive: false
    }).addTo(map);
    map.fitBounds(accuracyRing.getBounds(), {maxZoom: 18, padding: [55, 55]});
  } else {
    map.setView(point, 17);
  }
  return true;
}

function readComputerLocation(message) {
  const request = ++locationRequest;
  const restored = message;
  if (!navigator.geolocation) {
    feedback(restored + "当前窗口无法读取电脑位置。", "success");
    return;
  }
  feedback(restored + "正在读取电脑位置…", "success");
  const stillCurrent = () => request === locationRequest && !state.position;
  navigator.geolocation.getCurrentPosition(
    ({coords}) => {
      if (!stillCurrent()) return;
      const shown = showRealLocation({
        lat: coords.latitude, lon: coords.longitude, accuracy: coords.accuracy, source: "电脑位置"
      });
      feedback(restored + (shown ? "蓝点为电脑位置。" : "电脑返回的位置无法标记。"), "success");
    },
    error => {
      if (!stillCurrent()) return;
      const details = {
        1: "电脑定位未获授权。请检查 Windows「设置 → 隐私和安全性 → 位置」。",
        2: "Windows 暂时无法确定电脑位置。",
        3: "读取电脑位置超时。"
      };
      feedback(restored + (details[error.code] || "无法读取电脑位置。"), "success");
    },
    {maximumAge: 0, timeout: 15000, enableHighAccuracy: true}
  );
}

function showState(next) {
  state = next;
  fields.device.classList.toggle("connected", Boolean(next.phone));
  fields["device-text"].textContent = next.phoneLabel || "未连接手机";
  fields["device-text"].title = next.connectionMessage || "";
  fields.current.hidden = !next.position;
  if (next.position) {
    document.getElementById("virtual-device-accuracy").textContent = next.platform === "android"
      ? "Android 测试精度参数：5 米（模拟值）。"
      : "iPhone 精度半径：接口未返回";
    hideRealLocation();
    const {lat, lon, mapRadius} = next.position;
    fields["current-position"].textContent = `${lat}, ${lon}`;
    const location = [Number(lat), Number(lon)];
    if (!appliedDot) {
      appliedDot = L.circleMarker(location, {
        radius: 4, weight: 1, color: "#fff", fillColor: "#08776e", fillOpacity: 1,
        interactive: false
      }).addTo(map);
    } else {
      appliedDot.setLatLng(location);
    }
    if (Number.isFinite(mapRadius) && mapRadius > 0) {
      fields["virtual-map-accuracy"].textContent = `地图点选参考半径（1 像素）约 ${mapRadius.toFixed(mapRadius < 0.1 ? 3 : 2)} 米`;
      if (!virtualRing) {
        virtualRing = L.circle(location, {
          radius: mapRadius, color: "#08776e", fillColor: "#55c9a8",
          fillOpacity: .14, weight: 1, dashArray: "3 2", interactive: false
        }).addTo(map);
      } else {
        virtualRing.setLatLng(location).setRadius(mapRadius);
      }
    } else {
      fields["virtual-map-accuracy"].textContent = "该坐标无地图点选误差估计。";
      virtualRing?.remove();
      virtualRing = null;
    }
  } else {
    appliedDot?.remove();
    virtualRing?.remove();
    appliedDot = null;
    virtualRing = null;
  }
  updateControls();
}

async function perform(method, waiting, ...args) {
  if (busy || !bridge) return;
  deviceCommand += 1;
  if (method === "apply" || method === "restore") locationRequest += 1;
  if (method === "restore") hideRealLocation();
  busy = true;
  updateControls();
  feedback(waiting);
  try {
    const result = await bridge[method](...args);
    showState(result);
    feedback(result.message, result.ok ? "success" : "error");
    if (method === "restore" && result.ok) {
      routeEditor.locationRestored();
      readComputerLocation(result.message);
    }
  } catch {
    feedback("工具未返回结果。请检查手机 USB 连接后重试。", "error");
  } finally {
    busy = false;
    updateControls();
  }
}

function showResults(places, message) {
  const box = fields["search-results"];
  box.replaceChildren();
  if (message) {
    const copy = document.createElement("p");
    copy.textContent = message;
    box.append(copy);
  } else {
    for (const place of places) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = place.label;
      button.addEventListener("click", () => {
        showPoint(place.lat, place.lon, place.label.split(/[，,]/, 1)[0], "已定位到搜索结果，可继续在地图上微调。", {centre: true});
        box.hidden = true;
      });
      box.append(button);
    }
  }
  box.hidden = false;
}

fields["search-form"].addEventListener("submit", async event => {
  event.preventDefault();
  const text = fields.query.value.trim();
  if (!text) return;
  const pair = /^([+-]?\d+(?:\.\d+)?)\s*(?:[,，]\s*|\s+)([+-]?\d+(?:\.\d+)?)$/.exec(text);
  if (pair) {
    if (Math.abs(Number(pair[1])) > 85.05112878 || Math.abs(Number(pair[2])) > 180) {
      showResults([], "请输入地图范围内的坐标，纬度在 ±85.05° 内，经度在 ±180° 内。");
      return;
    }
    showPoint(pair[1], pair[2], "输入的坐标", "按纬度、经度显示在地图上。", {centre: true});
    fields["search-results"].hidden = true;
    return;
  }
  if (!bridge) return;
  fields["search-button"].disabled = true;
  showResults([], "正在搜索地点…");
  try {
    const result = await bridge.search(text);
    const places = (result.places || []).filter(place => Number.isFinite(Number(place.lat))
      && Number.isFinite(Number(place.lon)) && Math.abs(Number(place.lat)) <= 85.05112878
      && Math.abs(Number(place.lon)) <= 180);
    showResults(places, result.ok ? (places.length ? "" : "没找到该地点。可以加上城市名再试。") : result.message);
  } catch {
    showResults([], "地点搜索暂时不可用。");
  } finally {
    fields["search-button"].disabled = false;
  }
});

map.on("click", event => {
  fields["search-results"].hidden = true;
  if (runningSimulator.selectEndpoint(event.latlng)) return;
  if (routeEditor.addFromMap(event.latlng)) return;
  showPoint(event.latlng.lat, event.latlng.lng, "地图选中的位置", "可以继续放大或点击其他位置调整。", {
    mapRadius: metresPerPixel(event.latlng.lat)
  });
});
map.on("zoomend moveend", calculateResolution);
fields.refresh.addEventListener("click", () => perform("refresh", "正在检查手机 USB 连接…"));
fields.apply.addEventListener("click", () => {
  if (chosenPoint) {
    const waiting = state.position ? "正在发送新坐标…" : "正在连接手机并发送坐标…";
    perform("apply", waiting, chosenPoint.lat, chosenPoint.lon, chosenPoint.mapRadius);
  }
});
fields.restore.addEventListener("click", () => perform("restore", "正在恢复真实定位…"));
document.addEventListener("keydown", event => {
  if (event.key === "Escape") fields["search-results"].hidden = true;
});

async function readDeviceStatus() {
  if (!bridge || busy || statusPending) return;
  const command = deviceCommand;
  statusPending = true;
  try {
    const stillActive = await bridge.status(!routeEditor.isActive());
    if (busy || command !== deviceCommand) return;
    if (state.position && !stillActive.position) {
      feedback("模拟会话已中断。重新连接后，可以点「恢复真实定位」。", "error");
    } else if (state.phoneLabel !== stillActive.phoneLabel || state.connectionMessage !== stillActive.connectionMessage) {
      feedback(stillActive.connectionMessage || `已连接 ${stillActive.phoneLabel}`, stillActive.phone ? "success" : "error");
    }
    showState(stillActive);
  } catch {
    if (!busy && command === deviceCommand) feedback("无法读取模拟状态，请刷新连接。", "error");
  } finally {
    statusPending = false;
  }
}

async function initBridge() {
  if (bridge || typeof window.pywebview?.api?.refresh !== "function") return;
  bridge = window.pywebview.api;
  await routeEditor.bind(bridge);
  if (routeEditor.isActive()) await readDeviceStatus();
  else perform("refresh", "正在检查手机 USB 连接…");
  window.setInterval(readDeviceStatus, 3500);
}

calculateResolution();
window.addEventListener("pywebviewready", initBridge);
initBridge();

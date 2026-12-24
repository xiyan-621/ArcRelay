"use strict";

function mountRouteEditor(map, {initialVenue, fitRoute, onVenueLock, onResumeVenue, onControlsChanged, restoreLocation}) {
  const control = name => document.getElementById(`route-${name}`);
  const singleTab = document.getElementById("single-tab");
  const singlePanel = document.getElementById("single-panel");
  const controls = Object.fromEntries([
    "tab", "panel", "presets", "new", "delete", "name", "save", "total", "add", "hint", "points",
    "pager", "prev", "next", "page", "interval", "limit", "start", "stop", "restore", "notice"
  ].map(name => [name, control(name)]));
  const pageSize = 30;
  const labels = L.layerGroup();
  const line = L.polyline([], {color: "#216e9b", opacity: .82, weight: 3, interactive: false, renderer: L.canvas(), smoothFactor: 0});
  let api;
  let device = {};
  let visible = false;
  let picking = false;
  let pending = false;
  let starting = false;
  let presetId = "";
  let dirty = false;
  let points = [];
  let preview = null;
  let distanceMeters = null;
  let cumulativeDistances = [];
  let progressEstimated = false;
  let page = 0;
  let selected = -1;
  let playback;
  let pollTimer = null;
  let polling = false;
  let venueId = initialVenue;
  let summaries = [];
  const drafts = new Map();

  const isPlaying = () => playback?.phase === "running" || playback?.phase === "stopping";
  const isActive = () => starting || isPlaying();
  const canEdit = () => !pending && !isActive();
  const currentPoint = () => playback?.sent ? playback.sent - 1 : -1;
  const pages = () => Math.max(1, Math.ceil(points.length / pageSize));

  function notice(message, kind = "") {
    if (controls.notice.textContent !== message) controls.notice.textContent = message;
    controls.notice.dataset.kind = kind;
  }

  function updateControls() {
    const locked = !canEdit();
    onVenueLock(locked);
    controls.presets.disabled = locked || !api;
    controls.new.disabled = locked;
    controls.delete.disabled = locked || !presetId || !api;
    controls.name.disabled = locked;
    controls.interval.disabled = locked;
    controls.limit.disabled = locked;
    controls.add.disabled = locked;
    controls.save.disabled = locked || !api || !points.length || !controls.name.value.trim();
    controls.start.disabled = locked || !api || !device.phone || device.busy || !points.length;
    controls.stop.disabled = !isPlaying() || playback.phase === "stopping";
    controls.restore.disabled = !api || starting || device.busy || (!device.phone && !device.canClear);
    for (const button of controls.points.querySelectorAll("button[data-edit]")) {
      button.disabled = locked || button.dataset.edge === "true";
    }
  }

  function setPicking(active) {
    picking = active;
    controls.add.setAttribute("aria-pressed", String(active));
    controls.add.textContent = active ? "结束加点" : "图上加点";
    controls.hint.textContent = active ? "加点中，点击地图添加下一个点。" : "引导线按编号连接，点列表可调整顺序。";
  }

  function paintMarkers() {
    labels.clearLayers();
    if (!visible && !isActive()) return;
    const size = map.getSize();
    // Reserve the full label rectangle, including digits that cross a cell boundary.
    // This affects rendering only. The underlying point sequence is never decimated.
    const unit = 4, cols = Math.ceil(size.x / unit), rows = Math.ceil(size.y / unit);
    const occupied = new Uint8Array(cols * rows);
    function reserve(x, y, w, h, force = false) {
      const left = Math.max(0, Math.floor(x / unit)), right = Math.min(cols, Math.ceil((x+w) / unit));
      const top = Math.max(0, Math.floor(y / unit)), bottom = Math.min(rows, Math.ceil((y+h) / unit));
      if (right <= left || bottom <= top) return false;
      if (!force) {
        for (let j=top; j<bottom; j++) for (let i=left; i<right; i++) {
          if (occupied[j*cols+i]) return false;
        }
      }
      for (let j=top; j<bottom; j++) occupied.fill(1, j*cols+left, j*cols+right);
      return true;
    }
    const rect = map.getContainer().getBoundingClientRect();
    for (const label of map.getContainer().querySelectorAll(".track-label, .field-name")) {
      const box = label.getBoundingClientRect();
      reserve(box.left-rect.left, box.top-rect.top, box.width, box.height, true);
    }
    const drawn = new Set();
    const current = currentPoint();
    function add(index) {
      if (!points[index] || drawn.has(index)) return;
      const {lat, lon} = points[index];
      const coordinate = [Number(lat), Number(lon)];
      const pixel = map.latLngToContainerPoint(coordinate);
      if (pixel.x < 0 || pixel.y < 0 || pixel.x > size.x || pixel.y > size.y) return;
      const width = Math.max(22, String(index + 1).length * 7 + 12);
      const gap = points.length > 60 ? 8 : 2;
      if (!reserve(pixel.x-width/2-gap, pixel.y-11-gap, width+2*gap, 22+2*gap,
                   index===current || (current<0 && index===selected))) return;
      drawn.add(index);
      const variant = index === current ? " current" : index === selected ? " selected" : "";
      L.marker(coordinate, {interactive: false, keyboard: false, zIndexOffset: index === current ? 1500 : 500,
        icon: L.divIcon({className: `route-map-number${variant}`, html: String(index + 1), iconSize: [width, 22]})}).addTo(labels);
    }
    for (const index of [current, selected, 0, points.length - 1]) add(index);
    for (let index = 0; index < points.length && drawn.size < 320; index++) add(index);
  }

  function updateMap({fit = false} = {}) {
    rebuildDistances();
    updateDistance();
    if (visible || isActive()) {
      const segments = [[]];
      for (const point of points) {
        if (point.breakBefore && segments.at(-1).length) segments.push([]);
        segments.at(-1).push([Number(point.lat), Number(point.lon)]);
      }
      line.setLatLngs(preview || segments).addTo(map);
      labels.addTo(map);
      const bounds = line.getBounds();
      if (fit && bounds.isValid()) fitRoute(bounds);
      paintMarkers();
    } else {
      line.remove();
      labels.remove();
      labels.clearLayers();
    }
  }

  function rebuildDistances() {
    const measured = points.length > 0 && points.every((point, index) =>
      Number.isFinite(point.distanceMeters) && point.distanceMeters >= 0
      && (index === 0 ? point.distanceMeters === 0 : point.distanceMeters >= points[index - 1].distanceMeters));
    progressEstimated = !measured;
    cumulativeDistances = points.length ? [0] : [];
    for (let i = 1; i < points.length; i++) {
      cumulativeDistances.push(measured ? points[i].distanceMeters : cumulativeDistances[i - 1]
        + map.distance([Number(points[i - 1].lat), Number(points[i - 1].lon)], [Number(points[i].lat), Number(points[i].lon)]));
    }
    // Older presets contain a full model distance but no per-point distances.
    // Preserve their total and estimate progress in proportion to the sampled polyline.
    if (!measured && Number.isFinite(distanceMeters) && cumulativeDistances.at(-1) > 0) {
      const scale = distanceMeters / cumulativeDistances.at(-1);
      cumulativeDistances = cumulativeDistances.map(value => value * scale);
    }
  }

  function updateDistance() {
    const field = name => document.getElementById(name);
    const modeled = Number.isFinite(distanceMeters) && distanceMeters >= 0;
    const distance = modeled ? distanceMeters : cumulativeDistances.at(-1) || 0;
    const sent = Math.max(0, Math.min(points.length, playback?.sent || 0));
    const done = Math.min(distance, sent ? cumulativeDistances[sent - 1] || 0 : 0);
    const remaining = Math.max(0, distance - done);
    const percent = distance > 0 ? done / distance * 100 : points.length && sent === points.length ? 100 : 0;
    const format = value => value.toLocaleString("zh-CN", {minimumFractionDigits: 1, maximumFractionDigits: 1});
    field("route-distance-title").textContent = modeled || !points.length ? "模拟路线总路程" : "顺序路线总路程（估算）";
    field("route-distance-value").textContent = points.length ? format(distance) : "—";
    field("route-distance-done").textContent = format(done);
    field("route-distance-remaining").textContent = points.length ? format(remaining) : "—";
    field("route-progress-percent").textContent = `${percent >= 100 ? "100" : (Math.floor(percent * 10) / 10).toFixed(1)}%`;
    field("route-progress").value = percent;
    const phase = {running: "定位中", stopping: "正在停止", stopped: "已停止", error: "发送中断", completed: "本次播放完成"};
    const status = playback ? phase[playback.phase] || "待开始" : "待开始";
    field("route-distance-detail").textContent = points.length
      ? `${status} · 已发送 ${sent} / ${points.length} 点 · 按成功发送点统计${progressEstimated ? "，路程进度为估算" : ""}`
      : "生成或加载路线后显示进度。";
  }

  function button(text, label, action) {
    const element = document.createElement("button");
    element.type = "button";
    element.textContent = text;
    element.title = label;
    element.setAttribute("aria-label", label);
    element.addEventListener("click", action);
    return element;
  }

  function renderList(scrollTo = -1) {
    page = Math.min(page, pages() - 1);
    const previousScroll = controls.points.scrollTop;
    const fragment = document.createDocumentFragment();
    for (let i = page * pageSize; i < Math.min((page + 1) * pageSize, points.length); i++) {
      const point = points[i];
      const item = document.createElement("li");
      item.dataset.index = i;
      item.dataset.selected = String(i === selected);
      item.dataset.current = String(i === currentPoint());
      const view = button("", `在地图查看第 ${i + 1} 点`, () => {
        selected = i;
        map.panTo([Number(point.lat), Number(point.lon)]);
        renderList();
        paintMarkers();
      });
      view.title = `第 ${i + 1} 点 · ${point.lat}, ${point.lon}`;
      view.className = "route-point-select";
      const number = document.createElement("strong");
      number.textContent = i + 1;
      const coordinates = document.createElement("span");
      coordinates.textContent = `${Number(point.lat).toFixed(5)}, ${Number(point.lon).toFixed(5)}`;
      view.append(number, coordinates);
      if (Number.isFinite(point.time)) {
        const time = document.createElement("small");
        time.className = "route-point-time";
        time.textContent = `${Number(point.time.toFixed(2))} 秒`;
        view.title += ` · ${time.textContent}`;
        view.append(time);
      }
      const up = button("↑", `上移第 ${i + 1} 点`, () => editPoint(i, i - 1));
      const down = button("↓", `下移第 ${i + 1} 点`, () => editPoint(i, i + 1));
      const remove = button("×", `删除第 ${i + 1} 点`, () => editPoint(i, null));
      for (const action of [up, down, remove]) action.dataset.edit = "true";
      up.dataset.edge = String(i === 0);
      down.dataset.edge = String(i === points.length - 1);
      item.append(view, up, down, remove);
      fragment.append(item);
    }
    controls.points.replaceChildren(fragment);
    controls.points.scrollTop = previousScroll;
    if (scrollTo >= 0) {
      const target = controls.points.querySelector(`[data-index="${scrollTo}"]`);
      if (target) {
        const delta = target.getBoundingClientRect().top - controls.points.getBoundingClientRect().top;
        controls.points.scrollTop += delta - 42;
      }
    }
    controls.total.textContent = points.length;
    controls.pager.hidden = pages() === 1;
    controls.page.textContent = `${page + 1} / ${pages()}`;
    controls.prev.disabled = page === 0;
    controls.next.disabled = page >= pages() - 1;
    updateControls();
  }

  function editPoint(index, destination) {
    if (!canEdit() || !points[index]) return;
    useFixedInterval(true);
    const [point] = points.splice(index, 1);
    if (destination !== null) points.splice(destination, 0, point);
    selected = destination ?? Math.min(index, points.length - 1);
    page = Math.max(0, Math.floor(selected / pageSize));
    dirty = true;
    playback = null;
    renderList(selected);
    updateMap();
  }

  function togglePanel(open) {
    visible = open;
    singleTab.setAttribute("aria-pressed", String(!open));
    controls.tab.setAttribute("aria-pressed", String(open));
    singlePanel.hidden = open;
    controls.panel.hidden = !open;
    if (!visible) setPicking(false);
    updateMap();
  }

  function updatePresets(presets) {
    summaries = presets;
    const options = [new Option("未保存路线", "")];
    for (const preset of summaries) {
      // Presets made by the previous single-course build belong to its original workspace.
      if ((preset.venueId || initialVenue) !== venueId) continue;
      options.push(new Option(`${preset.name}（${preset.count} 点）`, preset.id));
    }
    controls.presets.replaceChildren(...options);
    controls.presets.value = presetId;
  }

  function loadDraft(route, fit = Boolean(route)) {
    presetId = route?.id || "";
    points = route?.points || [];
    preview = route?.preview || null;
    distanceMeters = Number.isFinite(route?.distanceMeters) && route.distanceMeters >= 0 ? route.distanceMeters : null;
    controls.name.value = route?.name || "";
    controls.interval.value = route?.interval ?? 5;
    controls.limit.value = "";
    controls.presets.value = presetId;
    page = 0;
    selected = -1;
    playback = null;
    dirty = false;
    setPicking(false);
    renderList();
    updateMap({fit});
  }

  function switchVenue(id) {
    if (!canEdit() || id === venueId) return;
    drafts.set(venueId, {
      id: presetId, name: controls.name.value, points, preview, distanceMeters,
      interval: controls.interval.value, limit: controls.limit.value, dirty, selected, page,
      message: controls.notice.textContent, kind: controls.notice.dataset.kind, playback
    });
    venueId = id;
    const next = drafts.get(id);
    drafts.delete(id);
    updatePresets(summaries);
    loadDraft(next, false);
    if (next) {
      dirty = next.dirty;
      page = next.page;
      selected = next.selected;
      playback = next.playback;
      controls.limit.value = next.limit;
      renderList(selected);
      updateDistance();
      paintMarkers();
    }
    notice(next?.message ?? "", next?.kind ?? "");
  }

  function useFixedInterval(editedPoints = false) {
    if (editedPoints) { preview = null; distanceMeters = null; }
    if (points.length && "time" in points[0]) {
      points = points.map(({time, ...point}) => point);
      notice("这条路线将按切换间隔发点。重新生成跑步路线可按新间隔采样。");
    }
    if (editedPoints) points = points.map(({lat, lon}) => ({lat, lon}));
  }

  function canReplaceDraft() {
    return !dirty || window.confirm("当前路线有未保存的修改。切换后舍弃这些修改？");
  }

  async function request(method, ...args) {
    const result = await api[method](...args);
    if (!result?.ok) throw new Error(result?.message || "定位台没有返回有效结果。");
    return result;
  }

  async function changePreset(operation) {
    if (!api || !canEdit()) return;
    pending = true;
    updateControls();
    try {
      await operation();
    } catch (error) {
      notice(error.message || "无法操作本地预设。", "error");
    } finally {
      pending = false;
      updateControls();
    }
  }

  function schedulePoll() {
    if (isPlaying() && pollTimer === null && !polling) {
      pollTimer = window.setTimeout(pollPlayback, 350);
    }
  }

  function showPlayback(next) {
    if (!next || (playback && playback.id !== next.id)) return;
    if (playback && (next.sent < playback.sent || (playback.phase === "stopping" && next.phase === "running"))) return;
    const advanced = next.sent !== playback?.sent;
    playback = next;
    updateDistance();
    notice(next.message, next.phase === "error" ? "error" : next.phase === "completed" ? "success" : "");
    if (advanced && next.sent) {
      page = Math.floor((next.sent - 1) / pageSize);
      renderList(next.sent - 1);
      paintMarkers();
    }
    if (!isPlaying() && !visible) updateMap();
    updateControls();
    onControlsChanged();
    schedulePoll();
  }

  async function pollPlayback() {
    pollTimer = null;
    const id = playback?.id;
    polling = true;
    try {
      const next = await api.route_status();
      if (id && playback?.id === id) showPlayback(next);
    } catch {
      if (id && playback?.id === id) notice("暂时无法读取播放进度，正在重试…", "error");
    } finally {
      polling = false;
      schedulePoll();
    }
  }

  singleTab.addEventListener("click", () => togglePanel(false));
  controls.tab.addEventListener("click", () => togglePanel(true));
  controls.add.addEventListener("click", () => { if (canEdit()) setPicking(!picking); });
  controls.name.addEventListener("input", () => { dirty = true; updateControls(); });
  controls.interval.addEventListener("input", () => {
    dirty = true;
    useFixedInterval();
    renderList();
  });
  controls.prev.addEventListener("click", () => { page--; renderList(page * pageSize); });
  controls.next.addEventListener("click", () => { page++; renderList(page * pageSize); });
  controls.new.addEventListener("click", () => {
    if (!canEdit() || !canReplaceDraft()) return;
    loadDraft(null);
    notice("");
    setPicking(true);
  });
  controls.presets.addEventListener("change", () => {
    const id = controls.presets.value;
    controls.presets.value = presetId;
    if (!canEdit() || !canReplaceDraft()) return;
    if (!id) { loadDraft(null); notice(""); return; }
    changePreset(async () => {
      const result = await request("route_load", id);
      if ((result.route.venueId || initialVenue) !== venueId) throw new Error("该预设属于其他场地，请切换场地后再加载。");
      loadDraft(result.route);
      notice(`已加载「${result.route.name}」。`, "success");
    });
  });
  controls.save.addEventListener("click", () => changePreset(async () => {
    const result = await request("route_save", presetId, controls.name.value, points, controls.interval.valueAsNumber, distanceMeters, venueId);
    presetId = result.id;
    controls.name.value = controls.name.value.trim();
    dirty = false;
    updatePresets(result.presets);
    notice("预设已保存到这台电脑。", "success");
  }));
  controls.delete.addEventListener("click", () => {
    if (!presetId || !window.confirm("删除这条本地预设？")) return;
    changePreset(async () => {
      const result = await request("route_delete", presetId);
      presetId = "";
      dirty = true;
      updatePresets(result.presets);
      notice("已删除预设。当前顺序点可另存。", "success");
    });
  });
  controls.start.addEventListener("click", async () => {
    if (controls.start.disabled) return;
    const interval = controls.interval.valueAsNumber;
    const limit = controls.limit.value === "" ? points.length : controls.limit.valueAsNumber;
    if (!Number.isFinite(interval) || interval <= 0) { notice("请输入大于 0 秒的切换间隔。", "error"); return; }
    if (controls.limit.validity.badInput || !Number.isInteger(limit) || limit < 1 || limit > points.length) {
      notice(`本次播放点数请输入 1 到 ${points.length}。`, "error");
      return;
    }
    setPicking(false);
    starting = true;
    playback = null;
    updateDistance();
    onControlsChanged();
    notice("正在启动顺序定位…");
    try {
      const result = await request("route_start", points.slice(0, limit), interval, venueId);
      playback = null;
      showPlayback(result.playback);
    } catch (error) {
      notice(error.message || "无法启动顺序定位。", "error");
    } finally {
      starting = false;
      onControlsChanged();
    }
  });
  controls.stop.addEventListener("click", async () => {
    const id = playback?.id;
    try {
      const next = await api.route_stop();
      if (id && playback?.id === id) showPlayback(next);
    } catch {
      if (id && playback?.id === id) notice("无法读取停止结果，正在检查播放状态…", "error");
    }
  });
  controls.restore.addEventListener("click", restoreLocation);
  map.on("moveend resize", paintMarkers);

  return {
    isActive,
    switchVenue,
    canSwitchVenue: canEdit,
    isStarting: () => starting,
    canGenerate: () => visible && canEdit(),
    finishPicking: () => setPicking(false),
    useGenerated({points: sampled, preview: path, interval, message, distanceMeters: distance}) {
      if (!visible || !canEdit() || !canReplaceDraft()) return false;
      loadDraft({points: sampled, preview: path, interval, distanceMeters: distance});
      dirty = true;
      notice(message, "success");
      return true;
    },
    setDevice(next) { device = next; updateControls(); },
    locationRestored() {
      playback = null;
      window.clearTimeout(pollTimer);
      pollTimer = null;
      renderList();
      updateMap();
      notice("已恢复真实定位。", "success");
    },
    async bind(next) {
      api = next;
      updateControls();
      try {
        const active = await api.route_status(true);
        if (active?.points && !playback && canEdit() && !dirty) {
          onResumeVenue(active.venueId || initialVenue);
          loadDraft({points: active.points, interval: active.interval, distanceMeters: active.points.at(-1)?.distanceMeters});
          togglePanel(true);
          showPlayback(active);
        }
      } catch {
        // Loading the locally saved presets can still succeed.
      }
      try {
        const result = await request("route_presets");
        updatePresets(result.presets);
      } catch (error) {
        notice(error.message || "无法读取本地预设。", "error");
      }
    },
    addFromMap(latlng) {
      if (!visible || !picking || !canEdit()) return false;
      useFixedInterval(true);
      const point = latlng.wrap();
      points.push({lat: point.lat.toFixed(7), lon: point.lng.toFixed(7)});
      selected = points.length - 1;
      page = Math.floor(selected / pageSize);
      dirty = true;
      playback = null;
      renderList(selected);
      updateMap();
      return true;
    }
  };
}

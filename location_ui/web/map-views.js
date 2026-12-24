"use strict";

function mountMapViewPresets(map, catalog, overlay, changeVenue) {
  const storageKey = "location-desk.map-views.v2";
  const select = document.getElementById("map-view-select");
  const name = document.getElementById("map-view-name");
  const status = document.getElementById("map-view-status");
  const remove = document.getElementById("map-view-delete");
  const save = document.getElementById("map-view-save");
  const go = document.getElementById("map-view-go");
  const buttons = document.getElementById("venue-buttons");
  const builtins = [...catalog.values()].map(v => ({
    id: v.id, venue: v.id, name: v.preset, title: v.preset + " · " + v.short, builtin: true
  }));
  const first = builtins[0];
  let selected = first.id;
  let custom = [];
  let locked = false;
  const all = () => [...builtins, ...custom];
  const find = id => all().find(v => v.id === id);
  const valid = v => v && typeof v.id === "string" && v.id.length > 0 && v.id.length <= 80
    && typeof v.name === "string" && v.name.trim().length > 0 && v.name.length <= 40
    && Number.isFinite(v.lat) && Math.abs(v.lat) <= 85.05112878
    && Number.isFinite(v.lon) && Math.abs(v.lon) <= 180
    && Number.isFinite(v.zoom) && v.zoom >= 0 && v.zoom <= 22 && typeof v.track === "boolean";

  function restore() {
    const raw = localStorage.getItem(storageKey) ?? localStorage.getItem("location-desk.map-views.v1");
    if (raw === null) return;
    const data = JSON.parse(raw);
    if (![1, 2].includes(data?.version) || !Array.isArray(data.presets)) throw new Error();
    for (const v of data.presets) {
      if (!valid(v) || find(v.id) || custom.length >= 50) continue;
      const old = data.version === 1;
      // Old releases allowed the user to overwrite the first map view. Preserve
      // an edited view, but don't duplicate the factory Wudong preset.
      if (old && v.id === "wudong-1" && v.name === first.name && v.track) {
        const bounds = L.latLngBounds(catalog.get(first.id).geometry.outer.contour);
        if (map.distance(bounds.getCenter(), [v.lat, v.lon]) < .05 &&
            v.zoom === Math.min(20, Math.floor(map.getBoundsZoom(bounds, false, L.point(124, 166))))) continue;
      }
      const venue = old ? first.id : v.venue;
      if (!catalog.has(venue)) continue;
      let title = v.name.trim();
      if (builtins.some(b => [b.name, b.title].includes(title))) title += "（自定义）";
      let suffix = 1, unique = title;
      while (custom.some(x => x.name === unique)) unique = title.slice(0, 35) + " (" + ++suffix + ")";
      custom.push({id: v.id, venue, name: unique, lat: v.lat, lon: v.lon, zoom: v.zoom, track: v.track});
    }
    selected = find(data.selected)?.id ?? first.id;
  }

  function persist() {
    try {
      localStorage.setItem(storageKey, JSON.stringify({version: 2, selected, presets: custom}));
      status.textContent = "";
    } catch {
      status.textContent = "当前视图可用，但无法保存到本机。";
    }
  }

  function render() {
    const view = find(selected);
    select.replaceChildren(...all().map(v => new Option(v.title || v.name, v.id)));
    select.value = selected;
    name.value = view.builtin ? "" : view.name;
    for (const button of buttons.children) {
      button.setAttribute("aria-pressed", String(button.dataset.venue === view.venue));
    }
    setLocked(locked);
  }

  function setLocked(value) {
    locked = value;
    for (const input of [select, save, go, name, ...buttons.children]) input.disabled = value;
    remove.disabled = value || !!find(selected).builtin;
  }

  function choose(id, remember = true) {
    const view = find(id);
    if (!view || locked || !changeVenue(view.venue)) {
      select.value = selected;
      return false;
    }
    selected = id;
    overlay.setVisible(view.builtin || view.track);
    if (view.builtin) overlay.focus();
    else map.setView([view.lat, view.lon], view.zoom, {animate: false});
    render();
    if (remember) persist();
    return true;
  }

  for (const venue of catalog.values()) {
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.venue = venue.id;
    button.title = venue.title + " · 切换并设为启动场地";
    button.setAttribute("aria-label", venue.title);
    button.textContent = venue.short;
    button.addEventListener("click", () => choose(venue.id));
    buttons.append(button);
  }
  select.addEventListener("change", () => choose(select.value));
  go.addEventListener("click", () => choose(selected, false));
  save.addEventListener("click", () => {
    const title = name.value.trim();
    if (!title || builtins.some(v => v.name === title || v.title === title)) {
      status.textContent = "请给自定义视图起一个与内置预设不同的名称。";
      name.focus();
      return;
    }
    const existing = custom.find(v => v.name === title);
    if (!existing && custom.length >= 50) {
      status.textContent = "最多保存 50 个自定义视图，请先删除不需要的预设。";
      return;
    }
    if (existing && existing.id !== selected && !window.confirm("已有同名视图，确定用当前地图覆盖它？")) return;
    const point = map.getCenter().wrap();
    const view = {
      id: existing?.id ?? crypto.randomUUID(), venue: overlay.current().id, name: title,
      lat: point.lat, lon: point.lng, zoom: map.getZoom(), track: overlay.visible()
    };
    if (!valid(view)) { status.textContent = "当前地图视图超出范围，请调整后重试。"; return; }
    if (existing) custom[custom.indexOf(existing)] = view;
    else custom.push(view);
    selected = view.id;
    render();
    persist();
    if (!status.textContent) status.textContent = "已保存，下次启动时显示此视图。";
  });
  remove.addEventListener("click", () => {
    const view = find(selected);
    if (view.builtin || locked || !window.confirm("确定删除这个自定义地图视图？")) return;
    custom = custom.filter(v => v.id !== selected);
    choose(view.venue);
  });

  try { restore(); }
  catch { status.textContent = "原预设无法读取，已使用上财武东的一号预设。"; }
  choose(selected, false);
  return {setLocked, choose};
}

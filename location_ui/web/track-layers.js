"use strict";

function mountTrackLayers(map, catalog) {
  const toggle = document.getElementById("track-toggle");
  const legend = document.getElementById("track-legend");
  const lines = L.layerGroup(), labels = L.layerGroup();
  let current, bounds;

  function refreshLabels() {
    if (map.hasLayer(lines) && map.getZoom() >= 17) labels.addTo(map);
    else labels.remove();
  }

  function draw(ring, ranges, color, active) {
    // Split by confidence before drawing. No line crosses a gap or bypasses a bend.
    const paths = [[], []];
    for (const [name, section] of Object.entries(ring.sections)) {
      const n = section.length - 1;
      let last = -1;
      for (let i = 0; i < n; i++) {
        const t = (i + .5) / n;
        const style = Number(ranges.some(([part, a, b]) => part === name && a <= t && t < b));
        if (style !== last) paths[style].push([section[i]]);
        paths[style].at(-1).push(section[i + 1]);
        last = style;
      }
    }
    paths.forEach((segments, dashed) => {
      if (!segments.length) return;
      const style = {interactive: false, smoothFactor: 0, lineCap: "round", dashArray: dashed ? "5 6" : null};
      L.polyline(segments, {...style, weight: active ? 4.5 : 3.7, color: "#fff", opacity: .9}).addTo(lines);
      L.polyline(segments, {...style, weight: active ? 2.4 : 1.8, color, opacity: active ? 1 : .85}).addTo(lines);
    });
  }

  function drawVenue(venue, active, paired) {
    const {inner, outer} = venue.geometry;
    bounds.extend(L.latLngBounds(outer.contour));
    L.polygon([outer.contour, inner.contour], {
      stroke: false, fillColor: "#e6a452", fillOpacity: active ? .15 : .03, interactive: false, smoothFactor: 0
    }).addTo(lines);
    draw(inner, venue.estimated.inner, "#006b67", active);
    draw(outer, venue.estimated.outer, "#98400e", active);
    // On the paired view keep the labels away from the narrow gap between the fields.
    const west = venue.side === "west";
    const edges = paired ? [
      [inner, west ? "right" : "left", venue.side, "inner", "最内圈", west ? .10 : .90],
      [outer, west ? "left" : "right", venue.side, "outer", "最外圈", west ? .72 : .28]
    ] : [
      [inner, "left", "west", "inner", "最内圈", .42], [outer, "right", "east", "outer", "最外圈", .42]
    ];
    for (const [ring, side, segment, key, text, t] of edges) {
      L.tooltip({direction: side, className: "track-label track-" + key, interactive: false, opacity: 1})
        .setLatLng(ring.at(segment, t)).setContent(text).addTo(labels);
    }
    if (paired) {
      const {lat, lon} = venue.geometry.origin;
      L.tooltip({direction: "center", className: "field-name" + (active ? " field-active" : ""),
                 interactive: false, opacity: 1})
        .setLatLng([lat, lon]).setContent(venue.fieldName + (active ? " · 当前" : "")).addTo(labels);
    }
  }

  function activate(id) {
    if (current?.id === id) return;
    const venue = catalog.get(id);
    if (!venue) throw new Error("找不到所选场地。");
    current = venue;
    labels.clearLayers();
    lines.clearLayers();
    bounds = L.latLngBounds([]);
    const neighbours = [...catalog.values()].filter(v => venue.campus && v.campus === venue.campus && v.id !== id);
    for (const neighbour of neighbours) drawVenue(neighbour, false, true);
    drawVenue(venue, true, neighbours.length > 0);
    document.getElementById("track-title").textContent = venue.title;
    document.getElementById("track-note").textContent = venue.note;
    document.getElementById("active-venue").textContent = venue.title;
    document.getElementById("run-venue").textContent = venue.title;
    const links = [...venue.links, ["卫星影像来源", "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer"]];
    document.getElementById("track-sources").replaceChildren(...links.map(([text, url]) => {
      const a = document.createElement("a");
      a.textContent = text;
      a.href = url;
      a.target = "_blank";
      a.rel = "noopener";
      return a;
    }));
    refreshLabels();
  }
  function focus(area = bounds) {
    const bottom = current.campus && map.getSize().x < 720 ? 80 : 40;
    map.fitBounds(area, {paddingTopLeft: [62, 119], paddingBottomRight: [62, bottom], maxZoom: 20, animate: false});
  }
  function fitRoute(area) {
    if (current.campus && map.hasLayer(lines) && bounds.pad(.20).contains(area)) {
      focus(L.latLngBounds(bounds.getSouthWest(), bounds.getNorthEast()).extend(area));
    } else {
      map.fitBounds(area, {padding: [60, 80], maxZoom: 19, animate: false});
    }
  }
  function setVisible(show) {
    toggle.setAttribute("aria-pressed", String(show));
    toggle.textContent = show ? "隐藏跑道" : "显示跑道";
    legend.hidden = !show;
    if (show) lines.addTo(map);
    else lines.remove();
    refreshLabels();
  }
  function show() {
    setVisible(true);
    if (!map.getBounds().contains(bounds) || map.getZoom() < 17.5) focus();
  }
  toggle.addEventListener("click", () => map.hasLayer(lines) ? setVisible(false) : show());
  map.on("zoomend", refreshLabels);
  return {activate, focus, fitRoute, show, setVisible, visible: () => map.hasLayer(lines), current: () => current};
}

function mountBasemaps(map) {
  const alert = document.getElementById("map-alert");
  const choices = document.querySelectorAll("[data-basemap]");
  const layers = {
    street: L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxNativeZoom: 19, maxZoom: 22,
      attribution: '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors'
    }),
    satellite: L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}", {
      maxNativeZoom: 19, maxZoom: 22,
      attribution: '<a href="https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer" target="_blank" rel="noopener">Esri</a>, Vantor, Earthstar Geographics, GIS User Community'
    })
  };
  let selected = null;
  for (const [id, layer] of Object.entries(layers)) {
    let loaded = 0, failed = 0;
    layer.on("loading", () => { loaded = 0; failed = 0; });
    layer.on("tileload", () => { loaded++; });
    layer.on("tileerror", () => { failed++; });
    layer.on("load", () => {
      if (id !== selected) return;
      alert.hidden = !failed;
      alert.textContent = (loaded ? "部分底图未加载。" : "底图暂时无法加载。") + "可切换底图或检查网络，跑道轮廓仍可用。";
    });
  }
  function switchTo(id) {
    const chosen = layers[id];
    if (!chosen) return;
    if (id === selected) { if (!alert.hidden) chosen.redraw(); return; }
    if (selected) layers[selected].remove();
    selected = id;
    alert.hidden = true;
    chosen.addTo(map);
    choices.forEach(button => button.setAttribute("aria-pressed", String(button.dataset.basemap === id)));
  }
  choices.forEach(button => button.addEventListener("click", () => switchTo(button.dataset.basemap)));
  switchTo("street");
}

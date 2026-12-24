"use strict";

function mountRuler(map) {
  const ruler = document.getElementById("ruler");
  const track = document.getElementById("ruler-track");
  const start = document.getElementById("ruler-start");
  const end = document.getElementById("ruler-end");
  const grip = document.getElementById("ruler-grip");
  const label = document.getElementById("ruler-distance");
  const hint = "拖动尺身或距离标签移动整把尺，拖动两端测直线距离";
  track.title = hint;
  grip.title = hint;
  start.title = "拖动测距起点";
  end.title = "拖动测距终点";

  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
  const distance = (from, to) => map.distance(
    map.containerPointToLatLng(from), map.containerPointToLatLng(to)
  );
  const bounds = () => {
    const size = map.getSize();
    return {left: 22, right: Math.max(22, size.x - 22), top: 46, bottom: Math.max(46, size.y - 30)};
  };
  const keepInView = point => {
    const {left, right, top, bottom} = bounds();
    return L.point(clamp(point.x, left, right), clamp(point.y, top, bottom));
  };

  const initial = L.point(36, Math.max(48, map.getSize().y - 54));
  const limit = distance(initial, initial.add([160, 0]));
  const power = 10 ** Math.floor(Math.log10(limit));
  const nice = (limit >= 5 * power ? 5 : limit >= 2 * power ? 2 : 1) * power;
  let a = keepInView(initial);
  let b = keepInView(initial.add([160 * nice / limit, 0]));
  let drag = null;

  function setPosition(element, point) {
    element.style.left = `${point.x}px`;
    element.style.top = `${point.y}px`;
  }

  function render() {
    const delta = b.subtract(a);
    track.style.width = `${a.distanceTo(b)}px`;
    track.style.transform = `translate(${a.x}px, ${a.y - 10}px) rotate(${Math.atan2(delta.y, delta.x)}rad)`;
    setPosition(start, a);
    setPosition(end, b);
    setPosition(grip, a.add(b).divideBy(2));

    const metres = distance(a, b);
    const value = metres >= 1_000
      ? `${(metres / 1_000).toFixed(metres >= 10_000 ? 1 : 2)} 公里`
      : `${metres.toFixed(metres >= 100 ? 0 : metres >= 10 ? 1 : 2)} 米`;
    const text = `约 ${value}`;
    label.textContent = text;
    grip.setAttribute("aria-label", `移动标尺，${text}`);
  }

  function update(kind, from, to, offset) {
    if (kind === "move") {
      const {left, right, top, bottom} = bounds();
      const x = clamp(offset.x, left - Math.min(from.x, to.x), right - Math.max(from.x, to.x));
      const y = clamp(offset.y, top - Math.min(from.y, to.y), bottom - Math.max(from.y, to.y));
      a = from.add([x, y]);
      b = to.add([x, y]);
    } else {
      const next = keepInView((kind === "start" ? from : to).add(offset));
      if (next.distanceTo(kind === "start" ? to : from) < 28) return;
      [a, b] = kind === "start" ? [next, to] : [from, next];
    }
    render();
  }

  function attach(element, kind) {
    element.addEventListener("pointerdown", event => {
      if (drag || !event.isPrimary || event.button !== 0) return;
      event.preventDefault();
      const point = L.point(event.clientX, event.clientY);
      drag = {id: event.pointerId, point, from: a, to: b};
      element.setPointerCapture(event.pointerId);
      ruler.classList.toggle("moving", kind === "move");
    });
    element.addEventListener("pointermove", event => {
      if (!drag || event.pointerId !== drag.id) return;
      const offset = L.point(event.clientX, event.clientY).subtract(drag.point);
      update(kind, drag.from, drag.to, offset);
    });
    element.addEventListener("lostpointercapture", () => {
      drag = null;
      ruler.classList.remove("moving");
    });
    element.addEventListener("keydown", event => {
      const step = event.shiftKey ? 10 : 2;
      const offsets = {ArrowUp: [0, -step], ArrowDown: [0, step], ArrowLeft: [-step, 0], ArrowRight: [step, 0]};
      if (!offsets[event.key]) return;
      event.preventDefault();
      update(kind, a, b, L.point(offsets[event.key]));
    });
  }

  attach(track, "move");
  attach(grip, "move");
  attach(start, "start");
  attach(end, "end");
  map.on("moveend zoomend", render);
  map.on("resize", () => {
    a = keepInView(a);
    b = keepInView(b);
    render();
  });
  render();
}

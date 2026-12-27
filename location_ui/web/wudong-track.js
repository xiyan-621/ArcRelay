"use strict";

function createWudongTrackGeometry() {
  // WGS84. Fitted to the Esri z19 tiles used by this map. See the image audit.
  const origin = {lat: 31.3059975, lon: 121.49325};
  const {toWgs84} = createLocalFrame(origin);
  const bearing = 24.5 * Math.PI / 180;
  const half = 42.195;
  const sectionNames = ["north", "west", "south", "east"];
  const samplesPerKnot = 16;
  // Radial distances in metres at eight knots per section. Both rings wrap at the NE seam.
  const inner = [
    [36.149, 36.434, 36.556, 36.53, 36.486, 36.396, 36.251, 35.97],
    [35.571, 35.315, 35.199, 35.114, 35.046, 34.997, 34.915, 34.91],
    [35.068, 35.589, 36.152, 36.615, 36.994, 37.208, 37.171, 36.882],
    [36.606, 36.434, 36.352, 36.316, 36.257, 36.222, 36.115, 36.036]
  ];
  const outer = [
    [48.638, 47.914, 47.309, 46.949, 46.732, 46.543, 46.552, 46.765],
    [46.773, 46.569, 46.312, 46.23, 46.182, 46.034, 45.898, 45.873],
    [45.975, 46.056, 46.009, 46.197, 46.621, 47.228, 47.984, 48.725],
    [49.318, 49.679, 49.74, 49.798, 49.726, 49.571, 49.372, 49.196]
  ];
  function point(along, across) {
    return toWgs84({
      x: Math.sin(bearing) * along + Math.cos(bearing) * across,
      y: -Math.cos(bearing) * along + Math.sin(bearing) * across
    });
  }
  function interpolateOffset(knots, position) {
    const index = Math.floor(position);
    const t = position - index;
    const at = value => knots[(value + knots.length) % knots.length];
    const before = at(index - 1);
    const start = at(index);
    const end = at(index + 1);
    const after = at(index + 2);
    return start + t * 0.5 * (end - before + t * (2 * before - 5 * start + 4 * end - after
      + t * (3 * (start - end) + after - before)));
  }

  function ring(rows) {
    const knots = rows.flat();
    const count = rows[0].length;
    function at(name, t) {
      const r = interpolateOffset(knots, (sectionNames.indexOf(name) + t) * count);
      if (name === "north") return point(-half - r * Math.sin(Math.PI * t), r * Math.cos(Math.PI * t));
      if (name === "south") return point(half + r * Math.sin(Math.PI * t), -r * Math.cos(Math.PI * t));
      if (name === "west") return point(half * (2 * t - 1), -r);
      if (name === "east") return point(half * (1 - 2 * t), r);
      throw new RangeError("未知跑道分段");
    }
    const sections = {};
    const steps = count * samplesPerKnot;
    for (const name of sectionNames) {
      sections[name] = Array.from({length: steps + 1}, (_, i) => at(name, i / steps));
    }
    return {at, sections, contour: sectionNames.flatMap(name => sections[name].slice(0, -1))};
  }
  return {origin, samplesPerKnot, inner: ring(inner), outer: ring(outer)};
}
